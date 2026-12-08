import { endClientSession, sessionGeneration } from "@/lib/client-session-cleanup";
import api from "@/lib/api-client";
import {
  IChangePassword,
  ICollabToken,
  IForgotPassword,
  ILogin,
  ILoginResponse,
  IPasswordReset,
  ISetupWorkspace,
  IVerifyUserToken,
} from "@/features/auth/types/auth.types";
import { IWorkspace } from "@/features/workspace/types/workspace.types.ts";

export async function login(data: ILogin): Promise<ILoginResponse> {
  const response = await api.post<ILoginResponse>("/auth/login", data);
  return response.data;
}

export async function logout(): Promise<boolean> {
  const generation = sessionGeneration();
  try {
    await api.post<void>("/auth/logout", undefined, { skipAuthRedirect: true });
  } catch (error) {
    if (error?.response?.status !== 401) throw error;
  }
  return endClientSession(generation);
}

export async function changePassword(
  data: IChangePassword,
): Promise<IChangePassword> {
  const req = await api.post<IChangePassword>("/auth/change-password", data);
  return req.data;
}

export async function setupWorkspace(
  data: ISetupWorkspace,
): Promise<IWorkspace> {
  const req = await api.post<IWorkspace>("/auth/setup", data);
  return req.data;
}

export async function forgotPassword(data: IForgotPassword): Promise<void> {
  await api.post<void>("/auth/forgot-password", data);
}

export async function passwordReset(
  data: IPasswordReset,
): Promise<{ requiresLogin?: boolean }> {
  const req = await api.post("/auth/password-reset", data);
  return req.data;
}

export async function verifyUserToken(data: IVerifyUserToken): Promise<any> {
  return api.post<any>("/auth/verify-token", data);
}

/**
 * Requests a collab token via a read-only endpoint.
 *
 * Switching to GET removes the unnecessary CSRF-header dependency
 * and prevents 403 errors during initial app startup.
 */
export async function getCollabToken(pageId: string): Promise<ICollabToken> {
  const req = await api.get<ICollabToken>("/auth/collab-token", {
    params: { pageId },
  });
  return req.data;
}
