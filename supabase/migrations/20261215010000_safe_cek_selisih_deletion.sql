
-- ============================================================
-- Safe deletion lifecycle for Cek Selisih versions.
-- Admin only. ACTIVE versions can never be deleted.
-- ============================================================

-- 1. Mark a version while its Drive files are being deleted.
alter table public.cek_selisih_runs
  add column if not exists deletion_pending boolean
  not null default false;

comment on column public.cek_selisih_runs.deletion_pending is
  'True while an Admin is deleting the version archive. Such a version cannot be activated.';

-- 2. Claim deletion. The period advisory lock serializes this
-- operation with activation and other deletion claims.
create or replace function public.claim_cek_selisih_run_deletion(
  p_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_fiscal_year integer;
  v_reporting_month integer;
begin
  if not public.is_admin() then
    raise exception 'Hanya Admin yang dapat menghapus versi Cek Selisih';
  end if;

  select fiscal_year, reporting_month
    into v_fiscal_year, v_reporting_month
    from public.cek_selisih_runs
   where id = p_id;

  if not found then
    raise exception 'Versi Cek Selisih tidak ditemukan';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    v_fiscal_year,
    v_reporting_month
  );

  update public.cek_selisih_runs
     set deletion_pending = true
   where id = p_id
     and status = 'SUPERSEDED'
     and deletion_pending = false;

  if not found then
    raise exception 'Versi tidak dapat dihapus. Pastikan statusnya SUPERSEDED dan tidak sedang diproses.';
  end if;
end;
$$;

-- 3. Release the claim if Google Drive deletion fails.
create or replace function public.release_cek_selisih_run_deletion(
  p_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_fiscal_year integer;
  v_reporting_month integer;
begin
  if not public.is_admin() then
    raise exception 'Hanya Admin yang dapat membatalkan proses penghapusan';
  end if;

  select fiscal_year, reporting_month
    into v_fiscal_year, v_reporting_month
    from public.cek_selisih_runs
   where id = p_id;

  if not found then
    raise exception 'Versi Cek Selisih tidak ditemukan';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    v_fiscal_year,
    v_reporting_month
  );

  update public.cek_selisih_runs
     set deletion_pending = false
   where id = p_id
     and status = 'SUPERSEDED'
     and deletion_pending = true;

  if not found then
    raise exception 'Penanda penghapusan tidak dapat dibatalkan.';
  end if;
end;
$$;

-- 4. Final deletion. Only a claimed SUPERSEDED version can be deleted.
create or replace function public.delete_cek_selisih_run(
  p_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_fiscal_year integer;
  v_reporting_month integer;
begin
  if not public.is_admin() then
    raise exception 'Hanya Admin yang dapat menghapus versi Cek Selisih';
  end if;

  select fiscal_year, reporting_month
    into v_fiscal_year, v_reporting_month
    from public.cek_selisih_runs
   where id = p_id;

  if not found then
    raise exception 'Versi Cek Selisih tidak ditemukan';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    v_fiscal_year,
    v_reporting_month
  );

  delete from public.cek_selisih_runs
   where id = p_id
     and status = 'SUPERSEDED'
     and deletion_pending = true;

  if not found then
    raise exception 'Hanya versi SUPERSEDED yang sudah dikunci untuk penghapusan yang boleh dihapus.';
  end if;
end;
$$;

-- 5. Replace activation function so a claimed version cannot
-- become ACTIVE while its Drive files are being deleted.
create or replace function public.activate_cek_selisih_run(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_fiscal_year integer;
  v_reporting_month integer;
  v_deletion_pending boolean;
begin
  if not public.is_admin() then
    raise exception 'Hanya Admin yang dapat mengaktifkan run Cek Selisih';
  end if;

  select fiscal_year, reporting_month
    into v_fiscal_year, v_reporting_month
    from public.cek_selisih_runs
   where id = p_id;

  if not found then
    raise exception 'Run Cek Selisih tidak ditemukan';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    v_fiscal_year,
    v_reporting_month
  );

  select deletion_pending
    into v_deletion_pending
    from public.cek_selisih_runs
   where id = p_id
   for update;

  if not found then
    raise exception 'Run Cek Selisih tidak ditemukan';
  end if;

  if v_deletion_pending then
    raise exception 'Versi sedang dalam proses penghapusan dan tidak dapat diaktifkan.';
  end if;

  update public.cek_selisih_runs
     set status = 'SUPERSEDED'
   where fiscal_year = v_fiscal_year
     and reporting_month = v_reporting_month
     and status = 'ACTIVE'
     and id <> p_id;

  update public.cek_selisih_runs
     set status = 'ACTIVE'
   where id = p_id
     and deletion_pending = false;
end;
$$;

-- 6. Restrict RPC access to authenticated users.
revoke all on function public.claim_cek_selisih_run_deletion(uuid)
  from public, anon;
revoke all on function public.release_cek_selisih_run_deletion(uuid)
  from public, anon;
revoke all on function public.delete_cek_selisih_run(uuid)
  from public, anon;
revoke all on function public.activate_cek_selisih_run(uuid)
  from public, anon;

grant execute on function public.claim_cek_selisih_run_deletion(uuid)
  to authenticated;
grant execute on function public.release_cek_selisih_run_deletion(uuid)
  to authenticated;
grant execute on function public.delete_cek_selisih_run(uuid)
  to authenticated;
grant execute on function public.activate_cek_selisih_run(uuid)
  to authenticated;
