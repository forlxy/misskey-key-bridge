function list(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item.trim()) : [];
}

function matchesAnyRule(value, rules) {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized) return false;
  return list(rules).some((rule) => rule.trim().toLowerCase() === normalized);
}

export function compileRegex(pattern) {
  if (!pattern) return null;
  if (pattern instanceof RegExp) return pattern;
  return new RegExp(String(pattern));
}

export function messageMatches(message, rules = {}) {
  if (list(rules.roomIds).length > 0 && !matchesAnyRule(message.roomId, rules.roomIds)) {
    return false;
  }

  const senderRules = [
    list(rules.senderIds).length > 0,
    list(rules.usernames).length > 0,
    list(rules.acct).length > 0,
  ].some(Boolean);

  const senderMatched = !senderRules
    || matchesAnyRule(message.sender?.id, rules.senderIds)
    || matchesAnyRule(message.sender?.username, rules.usernames)
    || matchesAnyRule(message.sender?.acct, rules.acct);

  if (!senderMatched) return false;

  const content = String(message.content || '');
  if (rules.prefix && !content.startsWith(String(rules.prefix))) return false;
  const regex = compileRegex(rules.contentRegex);
  if (regex && !regex.test(content)) return false;
  return true;
}
