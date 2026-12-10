import Image from "next/image";
import Link from "next/link";
import PhotoCarousel from "../components/PhotoCarousel.jsx";
import {
  Bestsellers,
  Newsletter,
  PhotoGallery,
  PromiseStrip,
  ReviewsStrip,
  ShopByCategory,
} from "../components/HomeSections.jsx";
import {
  getBestsellers,
  getApprovedRatingMap,
  getCategories,
  getRecentApprovedReviews,
  getFullDropProducts,
} from "../lib/products.js";
import { formatProductName } from "../lib/catalog.js";
import { brandAssetUrl } from "../lib/images.js";
import { listR2PublicUrls } from "../lib/storage.js";

/**
 * Home page — spec §4 block order:
 * announcement bar → hero → photo carousel → bestsellers → shop-by-category →
 * promise strip → reviews → gallery → newsletter. (Navbar and footer live in layout.jsx.)
 *
 * Server component: every read here is a direct server-side Prisma query, so stock levels
 * and approved-review counts are never served from a client cache or a stale build.
 */
export const dynamic = "force-dynamic";

export default async function Home() {
  const [bestsellers, categories, reviews, fullDrop, bannerUrls] = await Promise.all([
    getBestsellers(6),
    getCategories(),
    getRecentApprovedReviews(3),
    getFullDropProducts(16),
    listR2PublicUrls("banner"),
  ]);

  console.log(categories);

  const bestsellersRatingMap = await getApprovedRatingMap(
    bestsellers.map((p) => p.id),
  );

  return (
    <div className="bg-white text-neutral-900">
      <AnnouncementBar />

      <Hero />

      <div className="py-16 md:py-16">
        <PhotoCarousel slides={buildSlides(bannerUrls)} />
      </div>

      <Bestsellers products={bestsellers} ratingMap={bestsellersRatingMap} />
      <ShopByCategory categories={categories} />
      <PromiseStrip />
      <ReviewsStrip reviews={reviews} />
      <PhotoGallery images={buildGallery(fullDrop)} />
      <Newsletter />
    </div>
  );
}

/** Spec §4 block 1. */
function AnnouncementBar() {
  return (
    <p className="bg-neutral-900 px-4 py-2.5 text-center text-xs font-bold tracking-wide text-white sm:text-sm">
      Free shipping over Rs.999 · Cash on delivery · Anti-tarnish coated
    </p>
  );
}

/** Spec §4 block 3: mascot + tagline + CTAs. */
function Hero() {
  return (
    <section className="overflow-hidden px-4 py-12 md:py-20">
      <div className="mx-auto grid max-w-6xl items-center gap-10 md:grid-cols-2">
        <div>
          <p className="inline-block rounded-full bg-surface px-4 py-1.5 text-xs font-bold uppercase tracking-widest text-brand-dark ring-1 ring-border-brand">
            New drop
          </p>
          <h1 className="font-display mt-5 text-4xl font-black leading-[1.05] tracking-tight text-neutral-900 sm:text-5xl md:text-6xl">
            Worth the
            <span className="block text-brand">second look.</span>
          </h1>
          <p className="mt-5 max-w-prose text-lg text-neutral-600">
            Funky anti-tarnish jewellery that survives real life — and still turns heads by
            evening.
          </p>
          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <Link
              href="/shop"
              className="rounded-full bg-brand px-8 py-3.5 text-center font-bold text-white transition hover:bg-brand-dark focus-visible:outline focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-brand"
            >
              Shop the drop
            </Link>
            <Link
              href="#bestsellers"
              className="rounded-full border-2 border-neutral-900 px-8 py-3.5 text-center font-bold text-neutral-900 transition hover:bg-neutral-900 hover:text-white focus-visible:outline focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-brand"
            >
              See bestsellers
            </Link>
          </div>
        </div>

        {/* Source mascot PNG is square with an opaque background, so it is presented as a
            deliberate rounded brand tile rather than a cut-out. */}
        <div className="relative mx-auto w-full max-w-sm">
          <Image
            src={brandAssetUrl("assets/mascott.PNG")}
            alt="SideEye mascot"
            width={800}
            height={800}
            loading="eager"
            fetchPriority="high"
            decoding="async"
            sizes="(min-width: 768px) 40vw, 90vw"
            className="w-full rounded-3xl shadow-xl ring-1 ring-neutral-200"
          />
        </div>
      </div>
    </section>
  );
}

/**
 * Carousel slides: only renders images stored under `banner/` in the `sideeye` R2 bucket.
 */
function buildSlides(bannerUrls) {
  return (bannerUrls ?? [])
    .filter(Boolean)
    .map((src, idx) => ({
      src,
      alt: `SideEye banner ${idx + 1}`,
      caption: "Styled, not stashed.",
      href: "/shop",
    }));
}

/** Gallery ("The full drop") is built from Eye Special & Baddie products, linking to each product page. */
function buildGallery(products) {
  return products
    .filter((product) => product.images?.[0])
    .map((product) => {
      const displayName = formatProductName(product.name);
      return {
        src: product.images[0],
        alt: displayName,
        name: displayName,
        href: `/product/${product.slug}`,
        vibes: product.vibes,
      };
    });
}