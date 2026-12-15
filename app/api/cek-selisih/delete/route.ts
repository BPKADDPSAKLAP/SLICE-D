
import { NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/permissions";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FILE_ID_PATTERN = /^[a-zA-Z0-9_-]{10,}$/;

type DeleteResult = {
  ok?: unknown;
  results?: unknown;
  error?: unknown;
};

async function releaseDeletionClaim(
  supabase: Awaited<ReturnType<typeof createClient>>,
  runId: string
) {
  return supabase.rpc("release_cek_selisih_run_deletion", {
    p_id: runId,
  });
}

export async function POST(request: Request) {
  let claimedHere = false;

  try {
    // 1. Periksa autentikasi dan hak akses Admin.
    const profile = await getCurrentProfile();

    if (!profile || !profile.aktif) {
      return NextResponse.json(
        { ok: false, error: "Sesi login tidak valid." },
        { status: 401 }
      );
    }

    if (profile.role !== "admin") {
      return NextResponse.json(
        { ok: false, error: "Akses hanya untuk administrator." },
        { status: 403 }
      );
    }

    const supabase = await createClient();

    // 2. Periksa konfigurasi server.
    const scriptUrl = process.env.SLICE_D_APPS_SCRIPT_URL;
    const secret = process.env.SLICE_D_UPLOAD_SECRET;

    if (!scriptUrl || !secret) {
      return NextResponse.json(
        { ok: false, error: "Konfigurasi penghapusan belum lengkap." },
        { status: 500 }
      );
    }

    // 3. Validasi permintaan.
    let body: unknown;

    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { ok: false, error: "Format permintaan tidak valid." },
        { status: 400 }
      );
    }

    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body)
    ) {
      return NextResponse.json(
        { ok: false, error: "Format permintaan tidak valid." },
        { status: 400 }
      );
    }

    const runId = (body as { runId?: unknown }).runId;

    if (
      typeof runId !== "string" ||
      !UUID_PATTERN.test(runId)
    ) {
      return NextResponse.json(
        { ok: false, error: "ID versi tidak valid." },
        { status: 400 }
      );
    }

    // 4. Ambil data versi langsung dari Supabase.
    const { data: run, error: runError } = await supabase
      .from("cek_selisih_runs")
      .select(
        "id, status, deletion_pending, lra_manual_file_id, lra_program_file_id, result_file_id"
      )
      .eq("id", runId)
      .maybeSingle();

    if (runError) {
      return NextResponse.json(
        { ok: false, error: "Gagal memeriksa data versi." },
        { status: 500 }
      );
    }

    if (!run) {
      return NextResponse.json(
        { ok: false, error: "Versi Cek Selisih tidak ditemukan." },
        { status: 404 }
      );
    }

    // 5. Hanya versi SUPERSEDED yang boleh dihapus.
    if (run.status !== "SUPERSEDED") {
      return NextResponse.json(
        {
          ok: false,
          error: "Hanya versi SUPERSEDED yang dapat dihapus.",
        },
        { status: 409 }
      );
    }

    // 6. Kunci versi sebelum proses penghapusan.
    // Versi yang sudah terkunci boleh melanjutkan percobaan ulang.
    if (!run.deletion_pending) {
      const { error: claimError } = await supabase.rpc(
        "claim_cek_selisih_run_deletion",
        { p_id: run.id }
      );

      if (claimError) {
        return NextResponse.json(
          {
            ok: false,
            error:
              "Versi tidak dapat dikunci untuk penghapusan. Muat ulang dan coba lagi.",
          },
          { status: 409 }
        );
      }

      claimedHere = true;
    }

    // 7. Ambil ID file hanya dari data Supabase.
    const fileIds = Array.from(
      new Set(
        [
          run.lra_manual_file_id,
          run.lra_program_file_id,
          run.result_file_id,
        ].filter((id): id is string => id !== null)
      )
    );

    // 8. Periksa format seluruh ID file.
    if (!fileIds.every((id) => FILE_ID_PATTERN.test(id))) {
      if (claimedHere) {
        await releaseDeletionClaim(supabase, run.id);
      }

      return NextResponse.json(
        { ok: false, error: "Data ID arsip tidak valid." },
        { status: 500 }
      );
    }

    // 9. Pastikan file tidak digunakan versi lain.
    if (fileIds.length > 0) {
      const [manualRefs, programRefs, resultRefs] =
        await Promise.all([
          supabase
            .from("cek_selisih_runs")
            .select("id")
            .neq("id", run.id)
            .in("lra_manual_file_id", fileIds),

          supabase
            .from("cek_selisih_runs")
            .select("id")
            .neq("id", run.id)
            .in("lra_program_file_id", fileIds),

          supabase
            .from("cek_selisih_runs")
            .select("id")
            .neq("id", run.id)
            .in("result_file_id", fileIds),
        ]);

      const referenceError =
        manualRefs.error ||
        programRefs.error ||
        resultRefs.error;

      if (referenceError) {
        if (claimedHere) {
          await releaseDeletionClaim(supabase, run.id);
        }

        return NextResponse.json(
          {
            ok: false,
            error: "Gagal memeriksa penggunaan arsip oleh versi lain.",
          },
          { status: 500 }
        );
      }

      const hasSharedFiles =
        (manualRefs.data?.length ?? 0) > 0 ||
        (programRefs.data?.length ?? 0) > 0 ||
        (resultRefs.data?.length ?? 0) > 0;

      if (hasSharedFiles) {
        if (claimedHere) {
          await releaseDeletionClaim(supabase, run.id);
        }

        return NextResponse.json(
          {
            ok: false,
            error:
              "Penghapusan dibatalkan karena ada arsip yang masih digunakan versi lain.",
          },
          { status: 409 }
        );
      }
    }

    // 10. Pindahkan file ke Trash melalui Google Apps Script.
    // Jika tahap ini gagal atau hanya sebagian berhasil,
    // deletion_pending tetap aktif untuk mencegah aktivasi.
    if (fileIds.length > 0) {
      let response: Response;

      try {
        response = await fetch(scriptUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            action: "delete",
            secret,
            fileIds,
          }),
          cache: "no-store",
          signal: AbortSignal.timeout(30_000),
        });
      } catch {
        return NextResponse.json(
          {
            ok: false,
            error:
              "Google Drive tidak dapat dihubungi. Versi tetap terkunci; silakan coba ulang.",
          },
          { status: 502 }
        );
      }

      if (!response.ok) {
        return NextResponse.json(
          {
            ok: false,
            error:
              "Layanan Google Drive gagal. Versi tetap terkunci; silakan coba ulang.",
          },
          { status: 502 }
        );
      }

      let result: DeleteResult;

      try {
        result = (await response.json()) as DeleteResult;
      } catch {
        return NextResponse.json(
          {
            ok: false,
            error:
              "Respons Google Drive tidak valid. Versi tetap terkunci; silakan coba ulang.",
          },
          { status: 502 }
        );
      }

      // Pastikan setiap ID yang diminta berhasil diproses tepat satu kali.
      const returnedIds = new Set<string>();
      let validResults = true;

      if (Array.isArray(result.results)) {
        for (const item of result.results) {
          if (
            !item ||
            typeof item !== "object" ||
            Array.isArray(item)
          ) {
            validResults = false;
            break;
          }

          const entry = item as {
            fileId?: unknown;
            ok?: unknown;
          };

          if (
            typeof entry.fileId !== "string" ||
            entry.ok !== true ||
            !fileIds.includes(entry.fileId) ||
            returnedIds.has(entry.fileId)
          ) {
            validResults = false;
            break;
          }

          returnedIds.add(entry.fileId);
        }
      } else {
        validResults = false;
      }

      if (
        result.ok !== true ||
        !validResults ||
        returnedIds.size !== fileIds.length
      ) {
        return NextResponse.json(
          {
            ok: false,
            error:
              typeof result.error === "string"
                ? result.error
                : "Sebagian arsip gagal dipindahkan ke Trash. Versi tetap terkunci; silakan coba ulang.",
          },
          { status: 502 }
        );
      }
    }

    // 11. Semua file sudah berhasil dipindahkan ke Trash.
    // Sekarang hapus metadata versi dari Supabase.
    const { error: deleteError } = await supabase.rpc(
      "delete_cek_selisih_run",
      { p_id: run.id }
    );

    if (deleteError) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Arsip sudah dipindahkan ke Trash, tetapi metadata belum terhapus. Versi tetap terkunci; silakan coba ulang.",
        },
        { status: 500 }
      );
    }

    // 12. Penghapusan selesai.
    return NextResponse.json({
      ok: true,
      runId: run.id,
      deletedFileCount: fileIds.length,
    });
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: "Terjadi kesalahan saat menghapus arsip.",
      },
      { status: 500 }
    );
  }
}
