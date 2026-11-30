/**
 * Extracts a safe relative storage path inside the private `avatars` bucket
 * scoped to the authenticated user's folder (`<userId>/...`).
 * Handles raw storage paths, leading slashes, bucket-prefixed paths,
 * and full or signed Supabase Storage URLs.
 */
export function extractAvatarStoragePath(
  rawValue: string | null | undefined,
  userId: string
): string | null {
  if (!rawValue || !userId) return null;
  const trimmed = rawValue.trim();
  if (!trimmed) return null;

  let candidate = trimmed;

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const marker = "/avatars/";
      const idx = parsed.pathname.indexOf(marker);
      if (idx === -1) return null;
      candidate = decodeURIComponent(parsed.pathname.slice(idx + marker.length));
    } catch {
      return null;
    }
  } else {
    candidate = candidate.split("?")[0].replace(/^\/+/, "");
    if (candidate.startsWith("avatars/")) {
      candidate = candidate.slice("avatars/".length);
    }
  }

  candidate = candidate.replace(/^\/+/, "");
  if (!candidate.startsWith(`${userId}/`) || candidate.includes("..")) {
    return null;
  }

  return candidate;
}

/**
 * Collects all storage object paths for a user inside the `avatars` bucket,
 * combining the extracted `avatar_url` path and any objects listed under `<userId>/`.
 */
export async function collectUserAvatarPaths(
  storageBucket: {
    list: (
      path?: string
    ) => Promise<{ data: Array<{ name?: string | null }> | null; error?: any }>;
  },
  userId: string,
  currentAvatarUrl?: string | null
): Promise<string[]> {
  const paths = new Set<string>();

  const extracted = extractAvatarStoragePath(currentAvatarUrl, userId);
  if (extracted) {
    paths.add(extracted);
  }

  try {
    const { data: listed } = await storageBucket.list(userId);
    if (Array.isArray(listed)) {
      for (const entry of listed) {
        if (!entry?.name || entry.name === ".emptyFolderPlaceholder") continue;
        const fullPath = `${userId}/${entry.name.replace(/^\/+/, "")}`;
        if (fullPath.startsWith(`${userId}/`) && !fullPath.includes("..")) {
          paths.add(fullPath);
        }
      }
    }
  } catch {
    // Listing failure should not block removing the known avatar path
  }

  return Array.from(paths);
}
