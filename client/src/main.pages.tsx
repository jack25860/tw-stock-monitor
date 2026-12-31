import React, { useState } from "react";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ErrorBoundary } from "./_core/ErrorBoundary";
import Home from "./pages/Home";
import "./index.css";

// GitHub Pages（純靜態）入口：沒有後端、沒有資料庫，資料層由
// client/src/static/trpc-shim.ts 直接向證交所公開端點取得（見 vite.pages.config.ts 的 alias）。
function Root() {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <Home />
    </QueryClientProvider>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <Root />
    </ErrorBoundary>
  </React.StrictMode>,
);
