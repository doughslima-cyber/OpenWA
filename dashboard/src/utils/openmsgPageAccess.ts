/**
 * OpenMsg: the capabilities each fork page reads to render, beside upstream's DASHBOARD_PAGE_CAPABILITIES
 * (utils/dashboardAccess.ts). A key that blocks one of them gets neither the sidebar entry nor the route, as on
 * upstream's pages. The Account page is left out: changing one's own password needs no capability.
 */
export const OPENMSG_PAGE_CAPABILITIES = {
  '/campaigns': ['messages:read', 'sessions:read'],
  '/automations': ['automation:read', 'sessions:read'],
  '/users': ['apikeys:manage'],
} as const;

export type OpenMsgPagePath = keyof typeof OPENMSG_PAGE_CAPABILITIES;

export function isOpenMsgPagePath(path: string): path is OpenMsgPagePath {
  return Object.prototype.hasOwnProperty.call(OPENMSG_PAGE_CAPABILITIES, path);
}

/** A fork page is unavailable when the key blocks any capability it reads. */
export function canAccessOpenMsgPage(path: OpenMsgPagePath, deniedPermissions: readonly string[]): boolean {
  return !OPENMSG_PAGE_CAPABILITIES[path].some(capability => deniedPermissions.includes(capability));
}
