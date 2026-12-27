import { Elysia } from "elysia";
import { resolve, sep } from "node:path";
import { healthModule } from "./modules/health";
import { PortalError, toApiProblem } from "./errors";
import type { PortalDatabase } from "./db/database";
import { PortalOidcUnavailableError, type PortalOidcFlow } from "./oidc";
import type { ApplicationDirectoryProvider } from "./application-directory";
import { assignPortalGroupRoles, assignPortalUserRoles, authenticateExternalIdentity, canUserAccessApplication, changePassword, clearSessionCookie, createExternalGroupMapping, createLocalUser, createPortalGroup, createPortalRole, currentUser, deleteExternalGroupMapping, effectivePermissionSources, hasPermission, issuePasswordReset, listApplicationGrants, listExternalGroupMappings, listLocalUsers, listLocalUserSessions, listPortalGroups, listPortalPermissions, listPortalRoles, login, logout, replaceApplicationGrants, requestHasSameOrigin, requestIsSecure, resetPasswordWithToken, revokeLocalUserSession, rotateSession, setPortalGroupMembership, setPortalRolePermissions, updateLocalUser, updatePortalGroup, updatePortalRole } from "./auth";
import { createUserWorkspace, deleteUserWorkspace, duplicateUserWorkspace, getWorkspaceState, reorderUserWorkspaces, selectUserWorkspace, updateUserWorkspace } from "./workspaces";

export interface CreatePortalAppOptions {
  serveClient?: boolean;
  webRoot?: string;
  database?: PortalDatabase;
  oidc?: PortalOidcFlow;
  appDirectory?: ApplicationDirectoryProvider;
}

function validUserId(value: string) {
  return /^[1-9][0-9]{0,17}$/.test(value);
}

const oidcCookieNames = ["hanix_portal_oidc_state", "hanix_portal_oidc_nonce", "hanix_portal_oidc_verifier"] as const;

function requestCookie(request: Request, name: string) {
  return (request.headers.get("cookie") ?? "").split(";").map((entry) => entry.trim())
    .find((entry) => entry.startsWith(`${name}=`))?.slice(name.length + 1) ?? null;
}

function oidcTransactionCookie(name: string, value: string, secure: boolean) {
  return `${name}=${value}; Path=/api/oidc/callback; HttpOnly; SameSite=Lax; Max-Age=300${secure ? "; Secure" : ""}`;
}

function clearOidcTransactionCookies(secure: boolean) {
  return oidcCookieNames.map((name) => `${name}=; Path=/api/oidc/callback; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`);
}

function portalRedirect(location: string, cookies: string[]) {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 303, headers });
}

async function requireUserAdministrator(database: PortalDatabase, request: Request) {
  const user = await currentUser(database, request);
  if (!user) throw new PortalError(401, "unauthorized", "Sign in to manage Portal accounts.");
  if (user.mustChange) throw new PortalError(403, "forbidden", "Change the temporary password before administering Portal accounts.");
  if (!hasPermission(user, "identity.users.read")) throw new PortalError(403, "forbidden", "You do not have permission to manage Portal accounts.");
  return user;
}

async function requireWorkspaceUser(database: PortalDatabase, request: Request, mutate = false) {
  const user = await currentUser(database, request);
  if (!user) throw new PortalError(401, "unauthorized", "Sign in to use workspaces.");
  if (user.mustChange && mutate) throw new PortalError(403, "forbidden", "Change the temporary password before editing workspaces.");
  if (!hasPermission(user, "workspace.read")) throw new PortalError(403, "forbidden", "You do not have permission to use workspaces.");
  return user;
}

function workspaceProblem(reason: "invalid" | "duplicate" | "not_found" | "home_reserved") {
  const status = reason === "not_found" ? 404 : reason === "duplicate" ? 409 : reason === "home_reserved" ? 403 : 400;
  const code = reason === "not_found" ? "not_found" : reason === "duplicate" ? "conflict" : reason === "home_reserved" ? "forbidden" : "bad_request";
  const detail = reason === "not_found" ? "The selected workspace does not exist." : reason === "duplicate" ? "A workspace with that name already exists." : reason === "home_reserved" ? "The default Home workspace cannot be renamed or deleted." : "Select a valid workspace name, icon or order.";
  return new PortalError(status, code, detail);
}

export function createPortalApp(options: CreatePortalAppOptions = {}) {
  const app = new Elysia({ name: "hanix-portal" })
    .onError(({ error, set }) => {
      const problem = toApiProblem(error);
      set.status = problem.status;
      set.headers["content-type"] = "application/problem+json; charset=utf-8";
      set.headers["cache-control"] = "no-store";
      return problem.body;
    })
    .use(healthModule(options.database))
    .get("/api/auth/options", ({ set }) => {
      set.headers["cache-control"] = "no-store";
      return { oidcEnabled: options.oidc !== undefined };
    })
    .get("/api/auth/oidc/start", async ({ request }) => {
      if (!options.oidc) throw new PortalError(404, "not_found", "Authentik sign-in is not enabled for this Portal.");
      if (!requestIsSecure(request)) throw new PortalError(400, "bad_request", "Authentik sign-in requires the public HTTPS Portal route.");
      let transaction;
      try {
        transaction = await options.oidc.begin();
      } catch (error) {
        if (error instanceof PortalOidcUnavailableError) {
          throw new PortalError(503, "unavailable", error.message, true);
        }
        throw error;
      }
      return portalRedirect(transaction.authorizationUrl, [
        oidcTransactionCookie(oidcCookieNames[0], transaction.state, true),
        oidcTransactionCookie(oidcCookieNames[1], transaction.nonce, true),
        oidcTransactionCookie(oidcCookieNames[2], transaction.codeVerifier, true),
      ]);
    }, { detail: { summary: "Start a secure Authentik OIDC authorization-code flow" } })
    .get("/api/oidc/callback", async ({ request }) => {
      const callback = options.oidc?.callbackUrl(request);
      const redirect = new URL(callback?.origin ?? request.url);
      redirect.pathname = "/";
      redirect.search = "?auth=failed";
      const secure = requestIsSecure(request);
      if (!options.oidc || !options.database) return portalRedirect(redirect.href, clearOidcTransactionCookies(secure));
      const state = requestCookie(request, oidcCookieNames[0]);
      const nonce = requestCookie(request, oidcCookieNames[1]);
      const codeVerifier = requestCookie(request, oidcCookieNames[2]);
      if (!state || !nonce || !codeVerifier) return portalRedirect(redirect.href, clearOidcTransactionCookies(secure));
      try {
        const identity = await options.oidc.finish(callback!, { state, nonce, codeVerifier });
        const result = await authenticateExternalIdentity(options.database, {
          issuer: identity.issuer,
          subject: identity.subject,
          preferredUsername: identity.claims.preferred_username,
          displayName: identity.claims.name,
          groups: identity.claims.groups,
        }, secure);
        if (!result.ok) return portalRedirect(redirect.href, clearOidcTransactionCookies(secure));
        return portalRedirect(new URL("/", callback!).href, [result.cookie, ...clearOidcTransactionCookies(secure)]);
      } catch {
        return portalRedirect(redirect.href, clearOidcTransactionCookies(secure));
      }
    }, { detail: { summary: "Complete the Authentik OIDC identity callback" } })
    .post("/api/auth/login", async ({ request, set, body }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This sign-in request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal authentication is unavailable.");
      const input = body as { username?: unknown; password?: unknown };
      if (typeof input?.username !== "string" || typeof input?.password !== "string") throw new PortalError(400, "bad_request", "Enter a username and password.");
      set.headers["cache-control"] = "no-store";
      const result = await login(options.database, input.username, input.password, requestIsSecure(request));
      if (!result.ok) {
        set.status = 401;
        return { code: result.locked ? "temporarily_locked" : "invalid_credentials", detail: result.locked ? "Too many failed attempts. Try again in 15 minutes." : "The username or password is incorrect." };
      }
      set.headers["set-cookie"] = result.cookie;
      set.headers["cache-control"] = "no-store";
      return { user: { username: result.user.username, displayName: result.user.displayName, permissions: result.user.mustChange ? [] : result.user.permissions, mustChange: result.user.mustChange } };
    }, { detail: { summary: "Sign in to HaNix Portal" } })
    .post("/api/auth/logout", async ({ request, set }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This sign-out request did not come from the Portal.");
      set.headers["set-cookie"] = options.database
        ? await logout(options.database, request, requestIsSecure(request))
        : clearSessionCookie(requestIsSecure(request));
      set.headers["cache-control"] = "no-store";
      return { ok: true };
    }, { detail: { summary: "End the current Portal session" } })
    .get("/api/bootstrap", async ({ request, set }) => {
      if (!options.database) {
        set.status = 401;
        set.headers["cache-control"] = "no-store";
        return { status: 401, code: "unauthorized", title: "Sign in required", detail: "Sign in to load your HaNix Portal session.", retryable: false };
      }
      const user = await currentUser(options.database, request);
      if (!user) {
        set.status = 401;
        set.headers["cache-control"] = "no-store";
        return { status: 401, code: "unauthorized", title: "Sign in required", detail: "Sign in to load your HaNix Portal session.", retryable: false };
      }
      set.headers["cache-control"] = "no-store";
      const workspaceState = await getWorkspaceState(options.database, user.id);
      let applications = [] as Awaited<ReturnType<ApplicationDirectoryProvider["list"]>>;
      let applicationsAvailable = false;
      if (options.appDirectory) {
        try {
          applicationsAvailable = true;
          const catalog = await options.appDirectory.list();
          if (!user.mustChange) {
            for (const application of catalog) {
              if (await canUserAccessApplication(options.database, user, application.id, "access")) {
                applications.push(application);
              }
            }
          }
        } catch {
          applicationsAvailable = false;
          applications = [];
        }
      }
      return {
        session: { username: user.username, displayName: user.displayName, permissions: user.mustChange ? [] : user.permissions, mustChange: user.mustChange },
        applications,
        applicationsAvailable,
        ...workspaceState,
      };
    }, { detail: { summary: "Authenticated Portal bootstrap" } })
    .get("/api/workspaces", async ({ request, set }) => {
      if (!options.database) throw new PortalError(503, "unavailable", "Portal workspace storage is unavailable.");
      const user = await requireWorkspaceUser(options.database, request);
      set.headers["cache-control"] = "no-store";
      return await getWorkspaceState(options.database, user.id);
    }, { detail: { summary: "List the current user's saved workspaces and selection" } })
    .post("/api/workspaces", async ({ request, set, body }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This workspace request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal workspace storage is unavailable.");
      const user = await requireWorkspaceUser(options.database, request, true);
      const input = body as { name?: unknown; icon?: unknown };
      const result = await createUserWorkspace(options.database, user.id, input?.name, input?.icon);
      if (!result.ok) throw workspaceProblem(result.reason);
      set.status = 201; set.headers["cache-control"] = "no-store";
      return { workspace: result.value };
    }, { detail: { summary: "Create a private saved workspace" } })
    .patch("/api/workspaces/:workspaceId", async ({ request, set, params, body }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This workspace request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal workspace storage is unavailable.");
      const user = await requireWorkspaceUser(options.database, request, true);
      const input = body as { name?: unknown; icon?: unknown; layout?: unknown };
      if (input?.layout !== undefined) {
        if (!options.appDirectory) throw new PortalError(503, "unavailable", "The HaNix application directory is unavailable.");
        let catalog;
        try { catalog = await options.appDirectory.list(); }
        catch { throw new PortalError(503, "unavailable", "The HaNix application directory is unavailable."); }
        const items = (input.layout as { items?: unknown } | null)?.items;
        if (Array.isArray(items)) {
          for (const item of items) {
            if (!item || typeof item !== "object" || !("applicationId" in item)) continue;
            const applicationId = String((item as { applicationId: unknown }).applicationId);
            if (!catalog.some((application) => application.id === applicationId) || !await canUserAccessApplication(options.database, user, applicationId, "access")) {
              throw new PortalError(403, "forbidden", "A workspace application is not available to this account.");
            }
          }
        }
      }
      const result = await updateUserWorkspace(options.database, user.id, params.workspaceId, input);
      if (!result.ok) throw workspaceProblem(result.reason);
      set.headers["cache-control"] = "no-store";
      return { workspace: result.value };
    }, { detail: { summary: "Rename a saved workspace or assign its icon" } })
    .post("/api/workspaces/:workspaceId/duplicate", async ({ request, set, params, body }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This workspace request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal workspace storage is unavailable.");
      const user = await requireWorkspaceUser(options.database, request, true);
      const input = body as { name?: unknown } | undefined;
      const result = await duplicateUserWorkspace(options.database, user.id, params.workspaceId, input?.name);
      if (!result.ok) throw workspaceProblem(result.reason);
      set.status = 201; set.headers["cache-control"] = "no-store";
      return { workspace: result.value };
    }, { detail: { summary: "Duplicate a workspace and its saved layout" } })
    .put("/api/workspaces/order", async ({ request, set, body }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This workspace request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal workspace storage is unavailable.");
      const user = await requireWorkspaceUser(options.database, request, true);
      const input = body as { workspaceIds?: unknown };
      const result = await reorderUserWorkspaces(options.database, user.id, input?.workspaceIds);
      if (!result.ok) throw workspaceProblem(result.reason);
      set.headers["cache-control"] = "no-store";
      return { workspaces: result.value };
    }, { detail: { summary: "Save the current user's workspace order" } })
    .put("/api/workspaces/:workspaceId/select", async ({ request, set, params }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This workspace request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal workspace storage is unavailable.");
      const user = await requireWorkspaceUser(options.database, request, true);
      const result = await selectUserWorkspace(options.database, user.id, params.workspaceId);
      if (!result.ok) throw workspaceProblem(result.reason);
      set.headers["cache-control"] = "no-store";
      return result.value;
    }, { detail: { summary: "Persist the selected workspace" } })
    .delete("/api/workspaces/:workspaceId", async ({ request, set, params }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This workspace request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal workspace storage is unavailable.");
      const user = await requireWorkspaceUser(options.database, request, true);
      const result = await deleteUserWorkspace(options.database, user.id, params.workspaceId);
      if (!result.ok) throw workspaceProblem(result.reason);
      set.headers["cache-control"] = "no-store";
      return { ok: true };
    }, { detail: { summary: "Delete a saved workspace without affecting its installed applications" } })
    .get("/api/applications/:applicationId/authorize", async ({ request, set, params, query }) => {
      if (!options.database) throw new PortalError(503, "unavailable", "Portal application authorization is unavailable.");
      const user = await currentUser(options.database, request);
      if (!user) throw new PortalError(401, "unauthorized", "Sign in to access this application.");
      if (user.mustChange) throw new PortalError(403, "forbidden", "Change the temporary password before opening applications.");
      if (!options.appDirectory) throw new PortalError(503, "unavailable", "The HaNix application directory is unavailable.");
      if (!/^[a-z][a-z0-9-]{1,62}$/.test(params.applicationId)) throw new PortalError(404, "not_found", "This application is not available.");
      const capability = query.capability ?? "access";
      if (capability !== "access" && capability !== "lifecycle") throw new PortalError(400, "bad_request", "The requested application capability is invalid.");
      let application;
      try {
        application = (await options.appDirectory.list()).find((item) => item.id === params.applicationId);
      } catch {
        throw new PortalError(503, "unavailable", "The HaNix application directory is unavailable.");
      }
      if (!application) throw new PortalError(404, "not_found", "This application is not currently available.");
      if (!await canUserAccessApplication(options.database, user, params.applicationId, capability)) throw new PortalError(403, "forbidden", "You do not have this application capability.");
      set.headers["cache-control"] = "no-store";
      return { applicationId: params.applicationId, capability, allowed: true, url: application.url };
    }, { detail: { summary: "Authorize an application access or lifecycle request" } })
    .get("/api/admin/users", async ({ request, set }) => {
      if (!options.database) throw new PortalError(503, "unavailable", "Portal account storage is unavailable.");
      await requireUserAdministrator(options.database, request);
      set.headers["cache-control"] = "no-store";
      return { users: await listLocalUsers(options.database) };
    }, { detail: { summary: "List local Portal accounts" } })
    .get("/api/admin/groups", async ({ request, set }) => {
      if (!options.database) throw new PortalError(503, "unavailable", "Portal group storage is unavailable.");
      await requireUserAdministrator(options.database, request);
      set.headers["cache-control"] = "no-store";
      return { groups: await listPortalGroups(options.database) };
    })
    .get("/api/admin/identity/group-mappings", async ({ request, set }) => {
      if (!options.database) throw new PortalError(503, "unavailable", "Portal identity mappings are unavailable.");
      await requireUserAdministrator(options.database, request);
      set.headers["cache-control"] = "no-store";
      return { issuer: options.oidc?.issuer ?? null, mappings: options.oidc ? await listExternalGroupMappings(options.database, options.oidc.issuer) : [] };
    })
    .post("/api/admin/identity/group-mappings", async ({ request, set, body }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This identity mapping request did not come from the Portal.");
      if (!options.database || !options.oidc) throw new PortalError(503, "unavailable", "Portal OIDC identity mappings are not configured.");
      await requireUserAdministrator(options.database, request);
      const input = body as { externalGroup?: unknown; groupId?: unknown };
      if (typeof input?.externalGroup !== "string" || typeof input?.groupId !== "string") throw new PortalError(400, "bad_request", "Select one exact Authentik group and an existing Portal group.");
      const result = await createExternalGroupMapping(options.database, options.oidc.issuer, input.externalGroup, input.groupId);
      if (!result.ok) throw new PortalError(result.reason === "mapping_exists" ? 409 : result.reason === "group_not_found" ? 404 : 400, result.reason === "mapping_exists" ? "conflict" : result.reason === "group_not_found" ? "not_found" : "bad_request", result.reason === "mapping_exists" ? "That Authentik group already has a Portal mapping." : result.reason === "group_not_found" ? "The selected Portal group no longer exists." : "The group mapping is invalid.");
      set.status = 201; set.headers["cache-control"] = "no-store"; return { id: result.id };
    })
    .delete("/api/admin/identity/group-mappings/:mappingId", async ({ request, params, set }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This identity mapping request did not come from the Portal.");
      if (!options.database || !options.oidc) throw new PortalError(503, "unavailable", "Portal OIDC identity mappings are not configured.");
      await requireUserAdministrator(options.database, request);
      if (!await deleteExternalGroupMapping(options.database, options.oidc.issuer, params.mappingId)) throw new PortalError(404, "not_found", "The selected identity mapping does not exist.");
      set.headers["cache-control"] = "no-store"; return { ok: true };
    })
    .post("/api/admin/groups", async ({ request, set, body }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This group request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal group storage is unavailable.");
      await requireUserAdministrator(options.database, request);
      const input = body as { name?: unknown; description?: unknown };
      if (typeof input?.name !== "string" || (input.description !== undefined && typeof input.description !== "string")) throw new PortalError(400, "bad_request", "Enter a group name and optional description.");
      const result = await createPortalGroup(options.database, input.name, typeof input.description === "string" ? input.description : "");
      if (!result.ok) throw new PortalError(result.reason === "group_exists" ? 409 : 400, result.reason === "group_exists" ? "conflict" : "bad_request", result.reason === "group_exists" ? "A group with that name or slug already exists." : "The group name or description does not meet Portal policy.");
      set.status = 201; set.headers["cache-control"] = "no-store"; return { group: result.group };
    })
    .patch("/api/admin/groups/:groupId", async ({ request, params, set, body }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This group request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal group storage is unavailable.");
      await requireUserAdministrator(options.database, request);
      if (!validUserId(params.groupId)) throw new PortalError(400, "bad_request", "The group identifier is invalid.");
      const input = body as { name?: unknown; description?: unknown };
      if (typeof input?.name !== "string" || (input.description !== undefined && typeof input.description !== "string")) throw new PortalError(400, "bad_request", "Enter a group name and optional description.");
      const result = await updatePortalGroup(options.database, params.groupId, input.name, typeof input.description === "string" ? input.description : "");
      if (!result.ok) throw new PortalError(result.reason === "group_exists" ? 409 : result.reason === "not_found" ? 404 : 400, result.reason === "group_exists" ? "conflict" : result.reason === "not_found" ? "not_found" : "bad_request", result.reason === "group_exists" ? "A group with that name or slug already exists." : result.reason === "not_found" ? "The selected group does not exist." : "The group name or description does not meet Portal policy.");
      set.headers["cache-control"] = "no-store"; return { ok: true };
    })
    .put("/api/admin/groups/:groupId/members/:userId", async ({ request, params, set, body }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This membership request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal group storage is unavailable.");
      await requireUserAdministrator(options.database, request);
      if (!validUserId(params.groupId) || !validUserId(params.userId)) throw new PortalError(400, "bad_request", "The group or user identifier is invalid.");
      const input = body as { member?: unknown };
      if (typeof input?.member !== "boolean") throw new PortalError(400, "bad_request", "Choose whether the user belongs to this group.");
      const result = await setPortalGroupMembership(options.database, params.groupId, params.userId, input.member);
      if (!result.ok) throw new PortalError(404, "not_found", "The selected group or user does not exist.");
      set.headers["cache-control"] = "no-store"; return { ok: true };
    })
    .put("/api/admin/users/:userId/roles", async ({ request, params, set, body }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This role request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal role storage is unavailable.");
      await requireUserAdministrator(options.database, request);
      if (!validUserId(params.userId)) throw new PortalError(400, "bad_request", "The user identifier is invalid.");
      const input = body as { roles?: unknown };
      if (!Array.isArray(input?.roles) || input.roles.some((role) => typeof role !== "string")) throw new PortalError(400, "bad_request", "Select valid Portal roles.");
      const result = await assignPortalUserRoles(options.database, params.userId, input.roles as string[]);
      if (!result.ok) throw new PortalError(result.reason === "not_found" ? 404 : 400, result.reason === "not_found" ? "not_found" : "bad_request", result.reason === "not_found" ? "The selected user does not exist." : "One or more role keys are invalid or unavailable.");
      set.headers["cache-control"] = "no-store"; return { roles: result.roles };
    })
    .put("/api/admin/groups/:groupId/roles", async ({ request, params, set, body }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This role request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal role storage is unavailable.");
      await requireUserAdministrator(options.database, request);
      if (!validUserId(params.groupId)) throw new PortalError(400, "bad_request", "The group identifier is invalid.");
      const input = body as { roles?: unknown };
      if (!Array.isArray(input?.roles) || input.roles.some((role) => typeof role !== "string")) throw new PortalError(400, "bad_request", "Select valid Portal roles.");
      const result = await assignPortalGroupRoles(options.database, params.groupId, input.roles as string[]);
      if (!result.ok) throw new PortalError(result.reason === "not_found" ? 404 : 400, result.reason === "not_found" ? "not_found" : "bad_request", result.reason === "not_found" ? "The selected group does not exist." : "One or more role keys are invalid or unavailable.");
      set.headers["cache-control"] = "no-store"; return { roles: result.roles };
    })
    .get("/api/admin/roles", async ({ request, set }) => {
      if (!options.database) throw new PortalError(503, "unavailable", "Portal role storage is unavailable.");
      await requireUserAdministrator(options.database, request);
      set.headers["cache-control"] = "no-store"; return { roles: await listPortalRoles(options.database), permissions: await listPortalPermissions(options.database) };
    })
    .get("/api/admin/applications/:applicationId/grants", async ({ request, params, set }) => {
      if (!options.database) throw new PortalError(503, "unavailable", "Portal application policy storage is unavailable.");
      await requireUserAdministrator(options.database, request);
      if (!/^[a-z][a-z0-9-]{1,62}$/.test(params.applicationId)) throw new PortalError(400, "bad_request", "The application identifier is invalid.");
      set.headers["cache-control"] = "no-store"; return { grants: await listApplicationGrants(options.database, params.applicationId) };
    })
    .put("/api/admin/applications/:applicationId/grants", async ({ request, params, set, body }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This application policy request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal application policy storage is unavailable.");
      const administrator = await requireUserAdministrator(options.database, request);
      if (!/^[a-z][a-z0-9-]{1,62}$/.test(params.applicationId)) throw new PortalError(400, "bad_request", "The application identifier is invalid.");
      const input = body as { grants?: unknown };
      if (!Array.isArray(input?.grants) || input.grants.some((grant) => !grant || typeof grant !== "object" || !["user", "group", "role"].includes(grant.type) || typeof grant.id !== "string" || !["access", "lifecycle"].includes(grant.capability))) throw new PortalError(400, "bad_request", "Select valid users, groups or roles and application capabilities.");
      const result = await replaceApplicationGrants(options.database, params.applicationId, input.grants as { type: "user" | "group" | "role"; id: string; capability: "access" | "lifecycle" }[], administrator.id);
      if (!result.ok) throw new PortalError(result.reason === "principal_not_found" ? 404 : 400, result.reason === "principal_not_found" ? "not_found" : "bad_request", result.reason === "principal_not_found" ? "One of the selected users, groups or roles no longer exists." : "The application grant list is invalid.");
      set.headers["cache-control"] = "no-store"; return { grants: await listApplicationGrants(options.database, params.applicationId) };
    })
    .get("/api/admin/users/:userId/effective-permissions", async ({ request, params, set }) => {
      if (!options.database) throw new PortalError(503, "unavailable", "Portal permission storage is unavailable.");
      await requireUserAdministrator(options.database, request);
      if (!validUserId(params.userId)) throw new PortalError(400, "bad_request", "The user identifier is invalid.");
      const exists = await options.database.sql`SELECT id FROM users WHERE id = ${params.userId}`;
      if (!exists.length) throw new PortalError(404, "not_found", "The selected user does not exist.");
      set.headers["cache-control"] = "no-store"; return { grants: await effectivePermissionSources(options.database, params.userId) };
    })
    .post("/api/admin/roles", async ({ request, set, body }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This role request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal role storage is unavailable.");
      await requireUserAdministrator(options.database, request);
      const input = body as { key?: unknown; name?: unknown };
      if (typeof input?.key !== "string" || typeof input.name !== "string") throw new PortalError(400, "bad_request", "Enter a role key and display name.");
      const result = await createPortalRole(options.database, input.key, input.name);
      if (!result.ok) throw new PortalError(result.reason === "role_exists" ? 409 : 400, result.reason === "role_exists" ? "conflict" : "bad_request", result.reason === "role_exists" ? "That role key is already in use." : "The role key or name does not meet Portal policy.");
      set.status = 201; set.headers["cache-control"] = "no-store"; return { role: result };
    })
    .patch("/api/admin/roles/:roleId", async ({ request, params, set, body }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This role request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal role storage is unavailable.");
      await requireUserAdministrator(options.database, request);
      if (!validUserId(params.roleId)) throw new PortalError(400, "bad_request", "The role identifier is invalid.");
      const input = body as { name?: unknown };
      if (typeof input?.name !== "string") throw new PortalError(400, "bad_request", "Enter a role display name.");
      const result = await updatePortalRole(options.database, params.roleId, input.name);
      if (!result.ok) throw new PortalError(result.reason === "not_found_or_system" ? 404 : 400, result.reason === "not_found_or_system" ? "not_found" : "bad_request", result.reason === "not_found_or_system" ? "The custom role does not exist." : "The role name does not meet Portal policy.");
      set.headers["cache-control"] = "no-store"; return { ok: true };
    })
    .put("/api/admin/roles/:roleId/permissions", async ({ request, params, set, body }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This permission request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal permission storage is unavailable.");
      await requireUserAdministrator(options.database, request);
      if (!validUserId(params.roleId)) throw new PortalError(400, "bad_request", "The role identifier is invalid.");
      const input = body as { grants?: unknown };
      if (!Array.isArray(input?.grants) || input.grants.some((grant) => !grant || typeof grant !== "object" || typeof grant.key !== "string" || (grant.resourceId !== undefined && typeof grant.resourceId !== "string"))) throw new PortalError(400, "bad_request", "Select valid permissions and optional resource scopes.");
      const result = await setPortalRolePermissions(options.database, params.roleId, input.grants as { key: string; resourceId?: string }[]);
      if (!result.ok) throw new PortalError(result.reason === "not_found_or_system" ? 404 : 400, result.reason === "not_found_or_system" ? "not_found" : "bad_request", result.reason === "not_found_or_system" ? "The custom role does not exist." : result.reason === "unknown_permission" ? "One or more permissions are not registered." : "The permission grant list is invalid.");
      set.headers["cache-control"] = "no-store"; return { ok: true };
    })
    .post("/api/admin/users", async ({ request, set, body }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This account request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal account storage is unavailable.");
      await requireUserAdministrator(options.database, request);
      const input = body as { username?: unknown; password?: unknown; role?: unknown };
      if (typeof input?.username !== "string" || typeof input.password !== "string" || (input.role !== "operator" && input.role !== "viewer")) {
        throw new PortalError(400, "bad_request", "Enter a username, initial password and supported local role.");
      }
      const result = await createLocalUser(options.database, input.username, input.password, input.role);
      if (!result.ok) {
        if (result.reason === "username_taken") throw new PortalError(409, "conflict", "That username is already in use.");
        throw new PortalError(400, "bad_request", "The username, password or role does not meet Portal policy.");
      }
      set.status = 201;
      set.headers["cache-control"] = "no-store";
      return { user: result.user };
    }, { detail: { summary: "Create a local Portal account" } })
    .patch("/api/admin/users/:userId", async ({ request, params, set, body }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This account request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal account storage is unavailable.");
      await requireUserAdministrator(options.database, request);
      if (!validUserId(params.userId)) throw new PortalError(400, "bad_request", "The user identifier is invalid.");
      const input = body as { username?: unknown; role?: unknown; enabled?: unknown };
      if (!input || Object.keys(input).length === 0 || (input.username !== undefined && typeof input.username !== "string") || (input.role !== undefined && input.role !== "operator" && input.role !== "viewer") || (input.enabled !== undefined && typeof input.enabled !== "boolean")) {
        throw new PortalError(400, "bad_request", "Only username, viewer/operator role and enabled state can be changed.");
      }
      const result = await updateLocalUser(options.database, params.userId, input as { username?: string; role?: "operator" | "viewer"; enabled?: boolean });
      if (!result.ok) {
        if (result.reason === "not_found") throw new PortalError(404, "not_found", "The selected Portal user does not exist.");
        if (result.reason === "last_global_admin") throw new PortalError(409, "conflict", "Keep at least one enabled global Administrator.");
        if (result.reason === "protected_global_admin") throw new PortalError(409, "conflict", "The protected global Administrator role cannot be changed here.");
        if (result.reason === "username_taken") throw new PortalError(409, "conflict", "That username is already in use.");
        if (result.reason === "reserved_username") throw new PortalError(409, "conflict", "The `admin` username is reserved for recovery.");
        throw new PortalError(400, "bad_request", "The username or role does not meet Portal policy.");
      }
      set.headers["cache-control"] = "no-store";
      return { user: result.user };
    }, { detail: { summary: "Update a local Portal account" } })
    .get("/api/admin/users/:userId/sessions", async ({ request, params, set }) => {
      if (!options.database) throw new PortalError(503, "unavailable", "Portal session storage is unavailable.");
      const administrator = await requireUserAdministrator(options.database, request);
      if (!validUserId(params.userId)) throw new PortalError(400, "bad_request", "The user identifier is invalid.");
      const users = await listLocalUsers(options.database);
      if (!users.some((user) => user.id === params.userId)) throw new PortalError(404, "not_found", "The selected Portal user does not exist.");
      set.headers["cache-control"] = "no-store";
      return { sessions: await listLocalUserSessions(options.database, params.userId, administrator.sessionId) };
    }, { detail: { summary: "List sessions for a local Portal account" } })
    .delete("/api/admin/users/:userId/sessions/:sessionId", async ({ request, params, set }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This session request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal session storage is unavailable.");
      const administrator = await requireUserAdministrator(options.database, request);
      if (!validUserId(params.userId) || !validUserId(params.sessionId)) throw new PortalError(400, "bad_request", "The user or session identifier is invalid.");
      const revoked = await revokeLocalUserSession(options.database, params.userId, params.sessionId);
      if (!revoked) throw new PortalError(404, "not_found", "The selected active session does not exist.");
      if (administrator.id === params.userId && administrator.sessionId === params.sessionId) set.headers["set-cookie"] = clearSessionCookie(requestIsSecure(request));
      set.headers["cache-control"] = "no-store";
      return { ok: true };
    }, { detail: { summary: "Revoke a local Portal session" } })
    .post("/api/auth/change-password", async ({ request, set, body }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This password request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal authentication is unavailable.");
      const user = await currentUser(options.database, request);
      if (!user) throw new PortalError(401, "unauthorized", "Sign in to change your password.");
      const input = body as { currentPassword?: unknown; newPassword?: unknown; confirmPassword?: unknown };
      if (typeof input?.currentPassword !== "string" || typeof input.newPassword !== "string" || typeof input.confirmPassword !== "string") {
        throw new PortalError(400, "bad_request", "Complete each password field.");
      }
      const result = await changePassword(options.database, user, input.currentPassword, input.newPassword, input.confirmPassword);
      if (!result.ok) throw new PortalError(400, "bad_request", result.message);
      set.headers["set-cookie"] = await rotateSession(options.database, user, requestIsSecure(request));
      set.headers["cache-control"] = "no-store";
      return { ok: true };
    }, { detail: { summary: "Change the current Portal password" } })
    .post("/api/admin/users/:userId/password-reset", async ({ request, params, set }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This reset request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal authentication is unavailable.");
      const administrator = await requireUserAdministrator(options.database, request);
      if (!validUserId(params.userId)) throw new PortalError(400, "bad_request", "The user identifier is invalid.");
      const token = await issuePasswordReset(options.database, params.userId, administrator.id);
      if (!token) throw new PortalError(404, "not_found", "The selected Portal user does not exist.");
      set.headers["cache-control"] = "no-store";
      return { token, expiresInSeconds: 600 };
    }, { detail: { summary: "Create a one-use password reset token" } })
    .post("/api/auth/reset-password", async ({ request, set, body }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This reset request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal authentication is unavailable.");
      const input = body as { token?: unknown; newPassword?: unknown; confirmPassword?: unknown };
      if (typeof input?.token !== "string" || typeof input.newPassword !== "string" || typeof input.confirmPassword !== "string") {
        throw new PortalError(400, "bad_request", "Complete each password reset field.");
      }
      const result = await resetPasswordWithToken(options.database, input.token, input.newPassword, input.confirmPassword);
      if (!result.ok) throw new PortalError(400, "bad_request", result.message);
      set.headers["cache-control"] = "no-store";
      return { ok: true };
    }, { detail: { summary: "Redeem a single-use Portal password reset" } });

  if (options.serveClient) {
    const root = resolve(options.webRoot ?? "dist/client");
    app
      .get("/", () => Bun.file(resolve(root, "index.html")))
      .get("/*", async ({ params, set }) => {
        const requested = typeof params["*"] === "string" ? params["*"] : "";
        const path = resolve(root, requested);
        if (path !== root && !path.startsWith(`${root}${sep}`)) {
          set.status = 404;
          return "Not found";
        }
        const file = Bun.file(path);
        if (!(await file.exists())) {
          set.status = 404;
          return "Not found";
        }
        return file;
      });
  }

  return app;
}
