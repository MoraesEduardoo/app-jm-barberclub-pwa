import { NextResponse } from "next/server";
import { listProducts } from "@/lib/actions/products";
import { requireBarber } from "@/lib/auth-server";

export const dynamic = "force-dynamic";

function projectPublicProduct(item) {
  return {
    id: item.id,
    name: item.name,
    description: item.description || null,
    price: Number(item.price || 0),
    image_url: item.image_url || null,
    category: item.category || "barbearia",
    is_convenience: Boolean(item.is_convenience),
    display_order: item.display_order ?? 0,
    in_stock: Number(item.stock_quantity || 0) > 0,
  };
}

/**
 * GET /api/products
 * Endpoint de consulta do catálogo de produtos.
 * Sem sessão autenticada de barbeiro, oculta custo (cost_price), margem, estoque exato e itens inativos.
 */
export async function GET() {
  try {
    const ctx = await requireBarber();
    const isAuthenticated = !ctx.error;

    const data = await listProducts();
    const safeList = Array.isArray(data) ? data : [];
    const responseList = isAuthenticated
      ? safeList
      : safeList.filter((item) => item?.is_active !== false).map(projectPublicProduct);

    return NextResponse.json(
      {
        ok: true,
        count: responseList.length,
        data: responseList,
      },
      {
        headers: {
          "Cache-Control": "no-store, max-age=0",
        },
      }
    );
  } catch (err) {
    console.error("[api/products] Erro ao consultar produtos:", err);
    return NextResponse.json(
      {
        ok: false,
        error: "Erro ao consultar produtos em estoque.",
        data: [],
      },
      { status: 500 }
    );
  }
}
