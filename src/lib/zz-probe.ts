import { acceptFailure } from "@/lib/diagnostics/accepted-failure"; export function f() { try { return 1; } catch (e) { acceptFailure("observer-callback", e); } }
