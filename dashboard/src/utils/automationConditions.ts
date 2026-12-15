// The two conditions the Autoreplies form models (OpenMsg). Anything else a rule carries is kept
// untouched and shown as "advanced".
import type { FilterCondition, RuleConditions } from '../services/automations';

/** What the form can show of a rule's conditions; `advanced` means it holds more than that. */
export interface ReadConditions {
  groups: boolean;
  keyword: string;
  advanced: boolean;
}

const NOT_GROUP: FilterCondition = { field: 'isGroup', operator: 'is', value: false };

/**
 * The form models two conditions: "not a group" and "body contains <keyword>". No condition at all
 * answers groups too (the API's default), so a rule without `isGroup is false` reads as groups on.
 */
export function readConditions(conditions: RuleConditions | null): ReadConditions {
  const list = conditions?.conditions ?? [];
  let groups = true;
  let keyword = '';
  let advanced = false;
  for (const condition of list) {
    if (condition.field === 'isGroup' && condition.operator === 'is' && condition.value === false) groups = false;
    else if (
      condition.field === 'body' &&
      condition.operator === 'contains' &&
      typeof condition.value === 'string' &&
      !condition.caseSensitive &&
      !keyword
    )
      keyword = condition.value;
    else advanced = true;
  }
  return { groups, keyword, advanced };
}

export function buildConditions(groups: boolean, keyword: string): RuleConditions | null {
  const list: FilterCondition[] = [];
  if (!groups) list.push(NOT_GROUP);
  if (keyword.trim()) list.push({ field: 'body', operator: 'contains', value: keyword.trim() });
  return list.length ? { conditions: list } : null;
}
