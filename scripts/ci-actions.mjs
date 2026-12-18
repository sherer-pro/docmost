export function actionsClient(repository, token) {
  if (!/^[\w.-]+\/[\w.-]+$/u.test(repository)) {
    throw new Error("Expected an owner/repository name");
  }
  const headers = { Accept: "application/vnd.github+json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  return async (resource) => {
    const response = await fetch(
      `https://api.github.com/repos/${repository}/actions/${resource}`,
      { headers, redirect: "error", signal: AbortSignal.timeout(10_000) },
    );
    if (!response.ok)
      throw new Error(`Actions API returned ${response.status}`);
    return response.json();
  };
}
