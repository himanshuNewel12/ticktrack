/** "Sanket Vartak" -> "SV". Emails use the part before the @. */
export function toShortInitials(name?: string | null): string {
  if (!name) return "";
  const clean = name.trim();
  const target = clean.includes("@") ? clean.split("@")[0].replace(/[._-]/g, " ") : clean;
  const parts = target.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/** Several people as "SV, TC". */
export function peopleInitials(people?: { name?: string | null; email?: string | null }[] | null): string {
  return (people ?? []).map((p) => toShortInitials(p.name || p.email)).filter(Boolean).join(", ");
}
