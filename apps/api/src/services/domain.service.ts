/* Report card domains: Cognitive (academic results), Affective (behaviour) and Psychomotor (skills).
   Affective and psychomotor traits are rated by staff from 1 (Poor) to 5 (Excellent) for each quarter. */
import { prisma } from "../config/prisma";

export const AFFECTIVE_TRAITS = ["Punctuality", "Neatness", "Honesty", "Politeness (Adab)", "Attentiveness", "Cooperation"];
export const PSYCHOMOTOR_TRAITS = ["Handwriting", "Arabic Calligraphy (Khat)", "Fluency of Recitation", "Practical Worship (Wudu & Salah)", "Computer / Typing Skills", "Sports & Games"];
export const RATING_LABELS: Record<number, string> = { 5: "Excellent", 4: "Very Good", 3: "Good", 2: "Fair", 1: "Poor" };

export type DomainRow = { trait: string; rating: number };
export type DomainData = { period: string; affective: DomainRow[]; psychomotor: DomainRow[]; hasAny: boolean };

function shape(map: Map<string, number>): { affective: DomainRow[]; psychomotor: DomainRow[]; hasAny: boolean } {
  const affective = AFFECTIVE_TRAITS.map((t) => ({ trait: t, rating: map.get(t) || 0 }));
  const psychomotor = PSYCHOMOTOR_TRAITS.map((t) => ({ trait: t, rating: map.get(t) || 0 }));
  return { affective, psychomotor, hasAny: affective.concat(psychomotor).some((r) => r.rating > 0) };
}

/* Ratings for one quarter. With no quarter given, use the latest quarter that has ratings, else the one given as fallback. */
export async function loadDomains(studentUserId: string, period: string | null, fallbackPeriod: string): Promise<DomainData> {
  let use = period;
  if (!use) {
    const latest = await prisma.domainRating.findFirst({ where: { studentUserId }, orderBy: { period: "desc" }, select: { period: true } });
    use = latest?.period || fallbackPeriod;
  }
  const rows = await prisma.domainRating.findMany({ where: { studentUserId, period: use } });
  const map = new Map<string, number>(rows.map((r) => [r.trait, r.rating]));
  return { period: use, ...shape(map) };
}
