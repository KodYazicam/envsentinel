// Secret-shaped values used by tests. They are assembled at runtime so the
// repository itself stays clean when scanned with `envsentinel scan .`.
export const FAKE_OPENAI_KEY = ["sk-", "abcdefghijklmnopqrstuvwxyz123456"].join("");
