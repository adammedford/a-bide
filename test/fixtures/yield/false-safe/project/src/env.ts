const API = process.env.A_BIDE_API_URL;
const { A_BIDE_TOKEN } = process.env;

export function apiUrl(path: string): string {
  return `${API}${path}`;
}

export function token(): string {
  return `${A_BIDE_TOKEN}`;
}
