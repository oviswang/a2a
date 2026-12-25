export interface ReadSkill { skill: { title: string; payload: { steps: string }; details: { goal: string } }; dropped: { what: string; name: string }[] }
export function readSkillMd(text: string): ReadSkill | { problem: string }
export function missingFields(content: Record<string, unknown>): string[]
