import { API_BASE, apiDelete, apiGet, apiPost } from './client';

const authPath = '/auth/open-auth';
const bindingPath = '/users/me/open-auth';

export interface OpenAuthIdentity {
  issuer: string;
  subject: string;
  display_name?: string;
}

export type BindingStatus = { enabled: boolean } & (
  { bound: false } | ({ bound: true; bound_at: string } & OpenAuthIdentity)
);

export type OpenAuthConfirmation = OpenAuthIdentity & { current_account: string } & (
  { kind: 'bind' } | { kind: 'switch' | 'login'; target_account: string }
);

export function getOpenAuthConfig(signal?: AbortSignal) {
  return apiGet<{ enabled: boolean }>(`${authPath}/config`, { signal });
}

export function openAuthLoginURL(returnTo: string) {
  const query = new URLSearchParams({ return_to: returnTo });
  return `${API_BASE}${authPath}/start?${query.toString()}`;
}

export function getBindingStatus(signal?: AbortSignal) {
  return apiGet<BindingStatus>(bindingPath, { signal });
}

export function startBinding(password: string) {
  return apiPost<{ authorization_url: string }>(bindingPath, { password });
}

export function unlinkOpenAuth(password: string) {
  return apiDelete<{ session_ended: boolean }>(bindingPath, { password });
}

export function getConfirmation(transaction: string, signal?: AbortSignal) {
  return apiGet<OpenAuthConfirmation>(`${authPath}/confirm`, { query: { transaction }, signal });
}

export function confirmOpenAuth(transaction: string, confirm: boolean) {
  return apiPost<{ return_to: string }>(`${authPath}/confirm`, { transaction, confirm });
}
