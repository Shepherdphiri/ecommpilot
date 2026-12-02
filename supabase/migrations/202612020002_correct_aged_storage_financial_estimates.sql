update public.recommendations as r
set
  estimated_revenue_at_risk_14d = 0,
  estimated_net_margin_risk_14d = round(greatest(coalesce(r.storage_fee_exposure, 0), 0) * 14 / 30, 2),
  estimated_recoverable_margin_14d = round(
    round(greatest(coalesce(r.storage_fee_exposure, 0), 0) * 14 / 30, 2) * 0.72,
    2
  ),
  priority_score = round(
    round(greatest(coalesce(r.storage_fee_exposure, 0), 0) * 14 / 30, 2) * 0.72
  )::integer
where r.category = 'aged_storage'
  and r.lifecycle_status in ('presented', 'accepted')
  and exists (
    select 1
    from public.issues as i
    where i.id = r.issue_id
      and i.status not in ('resolved', 'dismissed')
  )
  and not exists (
    select 1
    from public.tasks as t
    where t.recommendation_id = r.id
      and t.workspace_id = r.workspace_id
      and t.status in ('Resolved', 'Cancelled')
  );
