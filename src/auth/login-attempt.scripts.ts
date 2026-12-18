// Three keys in the same account-specific Redis hash slot: failures, cooldown,
// verification lease. Redis TTLs, not application clocks, define all deadlines.
export const ACQUIRE_LOGIN_ATTEMPT = `
  local count = tonumber(redis.call('GET', KEYS[1]) or '0')
  if not count or count < 0 or count > 10 or count ~= math.floor(count) then return -1 end
  if redis.call('EXISTS', KEYS[1]) == 1 and redis.call('PTTL', KEYS[1]) < 0 then return -1 end
  local cooldown = redis.call('PTTL', KEYS[2])
  if cooldown == -1 then return -1 end
  if cooldown >= 0 then return math.max(cooldown, 1) end
  local lease = redis.call('PTTL', KEYS[3])
  if lease == -1 then return -1 end
  if lease >= 0 then return math.max(math.min(lease, 1000), 1) end
  redis.call('SET', KEYS[3], ARGV[1], 'PX', 120000)
  return 0`;

export const FINISH_LOGIN_ATTEMPT = `
  if redis.call('GET', KEYS[3]) ~= ARGV[1] then return -1 end
  local wait = 0
  if ARGV[2] == 'success' then
    redis.call('DEL', KEYS[1], KEYS[2])
  elseif ARGV[2] == 'failure' then
    local count = tonumber(redis.call('GET', KEYS[1]) or '0')
    if not count or count < 0 or count > 10 or count ~= math.floor(count) then return -1 end
    count = math.min(count + 1, 10)
    redis.call('SET', KEYS[1], count, 'PX', 86400000)
    if count >= 5 then
      wait = math.min(30000 * (2 ^ (count - 5)), 900000)
      redis.call('SET', KEYS[2], '1', 'PX', wait)
    end
  elseif ARGV[2] ~= 'abort' then
    return -1
  end
  redis.call('DEL', KEYS[3])
  return wait`;
