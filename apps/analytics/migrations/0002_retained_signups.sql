INSERT INTO analytics_accounts (owner, covered, signup, signup_day)
SELECT owner, 0, occurred, (occurred / 86400000) * 86400000
FROM analytics_facts
WHERE name = 'signup_completed'
ON CONFLICT(owner) DO NOTHING;

INSERT INTO analytics_pending (signup_day, due)
SELECT DISTINCT signup_day, signup_day + 86400000
FROM analytics_accounts
WHERE covered = 0
ON CONFLICT(signup_day) DO NOTHING;
