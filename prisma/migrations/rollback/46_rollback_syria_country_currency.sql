-- ============================================================================
-- 46_rollback_syria_country_currency.sql
-- Safe rollback for Syria (SY) and Syrian Pound (SYP) in clinic_core.
-- Deletes rows only when unreferenced by tenants, registrations, cities, or billing.
-- ============================================================================

DELETE FROM clinic_core."countries" c
WHERE c."iso2" = 'SY'
  AND NOT EXISTS (SELECT 1 FROM clinic_core."tenants" t WHERE t."country_id" = c."id")
  AND NOT EXISTS (SELECT 1 FROM clinic_core."tenant_registrations" tr WHERE tr."country_id" = c."id")
  AND NOT EXISTS (SELECT 1 FROM clinic_core."cities" ci WHERE ci."country_id" = c."id")
  AND NOT EXISTS (SELECT 1 FROM clinic_core."tax_configurations" tc WHERE tc."country_id" = c."id");

DELETE FROM clinic_core."currencies" cur
WHERE cur."code" = 'SYP'
  AND NOT EXISTS (SELECT 1 FROM clinic_core."countries" c WHERE c."default_currency_id" = cur."id")
  AND NOT EXISTS (SELECT 1 FROM clinic_core."tenants" t WHERE t."default_currency_id" = cur."id")
  AND NOT EXISTS (SELECT 1 FROM clinic_core."tenant_registrations" tr WHERE tr."default_currency_id" = cur."id")
  AND NOT EXISTS (SELECT 1 FROM clinic_core."subscription_plans" sp WHERE sp."currency" = cur."code")
  AND NOT EXISTS (SELECT 1 FROM clinic_core."tenant_subscriptions" ts WHERE ts."currency" = cur."code")
  AND NOT EXISTS (SELECT 1 FROM clinic_core."billing_invoices" bi WHERE bi."currency" = cur."code")
  AND NOT EXISTS (SELECT 1 FROM clinic_core."billing_payments" bp WHERE bp."currency" = cur."code")
  AND NOT EXISTS (SELECT 1 FROM clinic_core."billing_refunds" br WHERE br."currency" = cur."code")
  AND NOT EXISTS (SELECT 1 FROM clinic_core."failed_payment_attempts" fp WHERE fp."currency" = cur."code");
