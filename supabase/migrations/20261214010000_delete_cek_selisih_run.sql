
-- ============================================================
-- Safe deletion of superseded Cek Selisih versions.
-- Admin only. ACTIVE versions cannot be deleted.
-- ============================================================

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
  v_status text;
begin
  if not public.is_admin() then
    raise exception 'Hanya Admin yang dapat menghapus versi Cek Selisih';
  end if;

  -- Read period without locking the row first.
  select fiscal_year, reporting_month
    into v_fiscal_year, v_reporting_month
    from public.cek_selisih_runs
   where id = p_id;

  if not found then
    raise exception 'Versi Cek Selisih tidak ditemukan';
  end if;

  -- Use the same period lock as create/activate functions.
  perform pg_catalog.pg_advisory_xact_lock(
    v_fiscal_year,
    v_reporting_month
  );

  -- Lock and re-check the target row.
  select status
    into v_status
    from public.cek_selisih_runs
   where id = p_id
   for update;

  if not found then
    raise exception 'Versi Cek Selisih tidak ditemukan';
  end if;

  if v_status <> 'SUPERSEDED' then
    raise exception 'Hanya versi SUPERSEDED yang boleh dihapus. Versi ACTIVE harus dipertahankan.';
  end if;

  delete from public.cek_selisih_runs
   where id = p_id
     and status = 'SUPERSEDED';

  if not found then
    raise exception 'Versi gagal dihapus.';
  end if;
end;
$$;

revoke all on function public.delete_cek_selisih_run(uuid)
  from public, anon;

grant execute on function public.delete_cek_selisih_run(uuid)
  to authenticated;
