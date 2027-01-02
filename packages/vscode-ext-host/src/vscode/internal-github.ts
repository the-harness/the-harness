import { EventEmitter, type CancellationToken } from "./types.ts";

export class GitHubError extends Error {
  readonly code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = "GitHubError";
    this.code = code;
  }
}

async function githubFetch(
  url: string,
  init: RequestInit,
  token?: CancellationToken,
): Promise<Response> {
  const controller = new AbortController();
  const subscription = token?.onCancellationRequested(() => controller.abort());
  try {
    const response = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "Harness",
        ...init.headers,
      },
    });
    if (response.status === 401 || response.status === 403) {
      throw new GitHubError(`GitHub authentication failed (${response.status})`, "authentication");
    }
    if (!response.ok) {
      throw new GitHubError(`GitHub request failed (${response.status})`, "request");
    }
    return response;
  } finally {
    subscription?.dispose();
  }
}

function createClient(accessToken?: string) {
  const invalidated = new EventEmitter<void>();
  const authHeaders: Record<string, string> = accessToken
    ? { Authorization: `Bearer ${accessToken}` }
    : {};
  return {
    onDidInvalidate: invalidated.event,
    gists: {
      async create(
        payload: { public?: boolean; description?: string; files: Record<string, { content: string }> },
        token?: CancellationToken,
      ) {
        const res = await githubFetch(
          "https://api.github.com/gists",
          {
            method: "POST",
            headers: { ...authHeaders, "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          },
          token,
        );
        const data = (await res.json()) as { id?: string; html_url?: string };
        return { id: data.id, htmlUrl: data.html_url };
      },
      async get(id: string, token?: CancellationToken) {
        const res = await githubFetch(
          `https://api.github.com/gists/${encodeURIComponent(id)}`,
          { method: "GET", headers: authHeaders },
          token,
        );
        const data = (await res.json()) as {
          id?: string;
          html_url?: string;
          files?: Record<string, { filename?: string; content?: string; truncated?: boolean }>;
        };
        return {
          id: data.id,
          htmlUrl: data.html_url,
          files: Object.values(data.files ?? {}).map((file) => ({
            filename: file.filename ?? "",
            content: file.content ?? "",
            truncated: Boolean(file.truncated),
            isBinary: false,
          })),
        };
      },
    },
    dispose() {
      invalidated.dispose();
    },
  };
}

export function createInternalGithubModule(
  getSessionToken: (sessionId: string) => Promise<string | undefined>,
) {
  return {
    GitHubError,
    async getClient(sessionId: string, _token?: CancellationToken) {
      const accessToken = await getSessionToken(sessionId);
      return createClient(accessToken);
    },
    async getAnonymousClient(_token?: CancellationToken) {
      return createClient();
    },
  };
}
