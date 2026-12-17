import { apiRequest } from "@/lib/auth";
import type { AdminUserRecord } from "@/components/webapp/admin/AdminUserDetailsView";

/**
 * Full admin profile for one user.
 * Uses the user-details route that is already live, and falls back to the
 * newer admin route when that one is deployed.
 */
export async function fetchAdminUserProfile(
  userId: string,
): Promise<AdminUserRecord | null> {
  const paths = [`/user/detail/${userId}`, `/admin/users/${userId}`];
  let lastError: unknown;

  for (const path of paths) {
    try {
      const res = await apiRequest<{ data?: AdminUserRecord }>(path);
      if (!res?.data) continue;
      const user = { ...res.data } as AdminUserRecord & Record<string, unknown>;
      delete user.password;
      delete user.emailVerificationCode;
      delete user.emailVerificationCodeExpires;
      return user;
    } catch (error) {
      lastError = error;
    }
  }

  if (lastError instanceof Error) throw lastError;
  return null;
}
