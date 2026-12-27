{
  description = "HaNix registry-managed portal";
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/f13cc2263db2091fb4650f8029eb334455cbde33";
    bun2nix.url = "github:nix-community/bun2nix?ref=2.1.2";
    bun2nix.inputs.nixpkgs.follows = "nixpkgs";
  };
  outputs = { self, nixpkgs, bun2nix, ... }:
    let
      system = "x86_64-linux";
      pkgs = import nixpkgs { inherit system; overlays = [ bun2nix.overlays.default ]; };
      package = pkgs.stdenvNoCC.mkDerivation {
        pname = "hanix-portal";
        version = "1.0.0-alpha.12";
        src = ./.;
        nativeBuildInputs = [ pkgs.bun pkgs.bun2nix.hook ];
        bunDeps = pkgs.bun2nix.fetchBunDeps { bunNix = ./bun.nix; };
        buildPhase = ''
          runHook preBuild
          bun run build
          runHook postBuild
        '';
        installPhase = ''
          runHook preInstall
          mkdir -p $out/lib/hanix-portal $out/bin
          cp -r dist $out/lib/hanix-portal/
          cat > $out/bin/hanix-portal <<EOF
          #!${pkgs.bash}/bin/bash
          cd $out/lib/hanix-portal
          exec ${pkgs.bun}/bin/bun dist/server.js "\$@"
          EOF
          chmod +x $out/bin/hanix-portal
          runHook postInstall
        '';
      };
    in {
      packages.${system}.default = package;
      nixosModules.default = ./nix/module.nix;
      nixosModules.portalStage = ./nix/stage-module.nix;
      hanixApps = {
        hanix-portal = {
          schemaVersion = 1;
          appId = "hanix.portal";
          instanceId = "hanix-portal";
          title = "HaNix Portal";
          description = "Secure workspace and administration portal for HaNix.";
          icon = "/favicon.svg";
          version = "1.0.0-alpha.12";
          sourceRevision = if self ? rev then self.rev else if self ? dirtyRev then self.dirtyRev else "uncommitted";
          systems = [ system ];
          capabilities = { web = true; sso = true; storage = true; vip = true; };
          module = self.nixosModules.default;
          inherit package;
          units = [ "hanix-portal.service" ];
          mainUnit = "hanix-portal.service";
          port = 8080;
          readiness = "http";
          readinessPath = "/health";
          startupTimeout = 120;
          shutdownTimeout = 30;
          resources = { cpuShares = 100; memoryBytes = 268435456; };
          dependencies = [ "postgresql" ];
          storage = [ "/srv/hanix/apps/hanix-portal" ];
        };
        hanix-portal-stage = {
          schemaVersion = 1;
          appId = "hanix.portal.stage";
          instanceId = "hanix-portal-stage";
          title = "HaNix Portal Staging";
          description = "Isolated protected staging instance for HaNix Portal releases.";
          icon = "/favicon.svg";
          version = "1.0.0-alpha.5";
          sourceRevision = if self ? rev then self.rev else if self ? dirtyRev then self.dirtyRev else "uncommitted";
          systems = [ system ];
          capabilities = { web = true; sso = false; storage = false; vip = true; };
          module = self.nixosModules.portalStage;
          inherit package;
          units = [ "hanix-portal-stage.service" ];
          mainUnit = "hanix-portal-stage.service";
          port = 8090;
          readiness = "http";
          readinessPath = "/health";
          startupTimeout = 30;
          shutdownTimeout = 30;
          resources = { cpuShares = 100; memoryBytes = 268435456; };
          dependencies = [ "postgresql" ];
          storage = [ ];
        };
      };
      checks.${system}.package = pkgs.runCommand "hanix-portal-package" { } ''
        test -x ${package}/bin/hanix-portal
        test -s ${package}/lib/hanix-portal/dist/server.js
        test -s ${package}/lib/hanix-portal/dist/client/index.html
        touch $out
      '';
    };
}
