import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import "./theme.css";

const root = document.getElementById("root");
if (!root) throw new Error("Portal root element was not found.");
createRoot(root).render(<StrictMode><App /></StrictMode>);
