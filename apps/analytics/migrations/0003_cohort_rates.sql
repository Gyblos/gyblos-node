CREATE VIEW `analytics_cohort_rates` AS SELECT signup_day,version,through,
 1.0*activated/nullif(activation_eligible,0) AS activation_7d,
 1.0*paid/nullif(paid_eligible,0) AS paid_30d,
 1.0*repeated/nullif(repeat_eligible,0) AS repeat_30d,
 1.0*retained_d1/nullif(eligible_d1,0) AS retention_d1,
 1.0*retained_d7/nullif(eligible_d7,0) AS retention_d7,
 1.0*retained_d30/nullif(eligible_d30,0) AS retention_d30
 FROM "analytics_cohorts";