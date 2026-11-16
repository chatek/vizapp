/**
 * Non-secret auth profile mirrored by the portal so `/play` can render the
 * correct topbar without sharing OIDC tokens or using cross-origin requests.
 * OIDC tokens remain in the portal's tab-local sessionStorage.
 */
export interface PortalAuthUser {
  name: string;
  sub: string;
  groups: string[];
}

const KEY = 'vm-auth-profile';

function readRaw(): PortalAuthUser | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PortalAuthUser> & { expiresAt?: number };
    if (
      typeof parsed.name !== 'string' ||
      typeof parsed.sub !== 'string' ||
      !Array.isArray(parsed.groups) ||
      parsed.groups.some((group) => typeof group !== 'string') ||
      typeof parsed.expiresAt !== 'number' ||
      parsed.expiresAt <= Date.now() / 1000
    ) {
      localStorage.removeItem(KEY);
      return null;
    }
    return {
      name: parsed.name,
      sub: parsed.sub,
      groups: parsed.groups,
    };
  } catch {
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* private mode: nothing stored */
    }
    return null;
  }
}

export function loadPortalUser(): PortalAuthUser | null {
  return readRaw();
}

/**
 * End the visible player sign-in state and hand the visitor to Authelia's
 * logout screen. The portal reads the removal through the storage event.
 */
export function portalSignOut(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* nothing stored */
  }
  window.location.assign('https://auth.vclawhub.com/logout');
}
