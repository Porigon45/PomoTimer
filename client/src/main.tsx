import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { MiniTimer } from "./MiniTimer";
import "./theme.css";
const queryClient = new QueryClient({defaultOptions:{queries:{retry:false,refetchOnWindowFocus:false}}});
createRoot(document.querySelector<HTMLElement>("[data-generated-space-root]")!).render(
  <QueryClientProvider client={queryClient}>{new URLSearchParams(location.search).get("view")==="mini"?<MiniTimer/>:<App/>}</QueryClientProvider>
);
