/** The page a guest link opens. It shows one shared thread to a browser with no T3 session. */
export const GUEST_PAGE_PATH = "/guest";

export function hasGuestAccess(pathname: string): boolean {
  return pathname === GUEST_PAGE_PATH || pathname === "/meet" || pathname === "/meet/";
}
