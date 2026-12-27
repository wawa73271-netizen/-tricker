import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { initializeSupabase } from "./lib/supabase";
import "./styles.css";

async function bootstrap() {
  await initializeSupabase();
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode><App /></React.StrictMode>,
  );
}

void bootstrap();
