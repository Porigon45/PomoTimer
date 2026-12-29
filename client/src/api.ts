import type { Action, Api, DesktopBridge, Result } from "../../desktop/contracts";
declare global { interface Window { pomo: DesktopBridge; } }
export const api = new Proxy({} as Api, {
  get: (_target, action: Action) => (args: never) => window.pomo.invoke(action,args),
});
export type ApiResponse<_T, A extends Action> = Result<A>;
