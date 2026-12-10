import { NextResponse } from "next/server";
import { listProducts } from "../../../lib/products.js";
import { parseShopParams } from "../../../lib/shop-filters.js";

/**
 * Paginated product listing API (`GET /api/products`).
 * Returns angle-1 thumbnail URLs only (no image byte proxying).
 */
export async function GET(req) {
  const { searchParams } = new URL(req.url);
  const paramsObj = Object.fromEntries(searchParams.entries());
  const state = parseShopParams(paramsObj);

  const page = Number.parseInt(searchParams.get("page") ?? "1", 10) || 1;
  const pageSize = Number.parseInt(searchParams.get("pageSize") ?? "16", 10) || 16;

  const result = await listProducts(
    {
      categorySlug: state.category,
      vibe: state.vibe,
      q: state.q,
      sort: state.sort,
    },
    { page, pageSize },
  );

  return NextResponse.json({
    ok: true,
    products: result.products,
    ratings: Object.fromEntries(result.ratingMap),
    totalCount: result.totalCount,
    page: result.page,
    pageSize: result.pageSize,
    totalPages: result.totalPages,
  });
}
