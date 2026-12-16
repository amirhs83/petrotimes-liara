import type { NextConfig } from "next";
import path from "path";

const isDev = process.env.NODE_ENV !== "production";

const cspDirectives = [
  "default-src 'self'",
  // Next.js injects inline boot/hydration scripts -> 'unsafe-inline' is required.
  // React-refresh (dev only) additionally needs 'unsafe-eval'.
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  // Tailwind + petro.css inline style attributes used across both subtrees
  "style-src 'self' 'unsafe-inline'",
  // blob: needed by react-easy-crop (object URLs created for the crop tool)
  "img-src 'self' data: https: blob:",
  "media-src 'self' https: blob:",
  "font-src 'self' data:",
  // market ticker iframe bridge polls same-origin; widget iframe = market host
  "connect-src 'self' https://market.petrotimes.ir",
  // video embeds (Aparat / YouTube) + the market widget iframe only
  "frame-src https://www.aparat.com https://aparat.com https://www.youtube.com https://www.youtube-nocookie.com https://market.petrotimes.ir",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: cspDirectives },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
  // HSTS only makes sense over HTTPS (production); never send it on localhost
  ...(isDev
    ? []
    : [
        {
          key: "Strict-Transport-Security",
          value: "max-age=63072000; includeSubDomains; preload",
        },
      ]),
];

const nextConfig: NextConfig = {
  output: "standalone",
  allowedDevOrigins: ["127.0.0.1", "localhost"],
  reactStrictMode: false,
  // SEO parity with the WordPress reference: no X-Powered-By header and no
  // generator meta — the stack must not be advertised.
  poweredByHeader: false,
  compiler: {
    removeConsole: process.env.NODE_ENV === "production" ? { exclude: ["error", "warn"] } : false,
  },
  images: {
    formats: ["image/avif", "image/webp"],
    minimumCacheTTL: 2592000,
    deviceSizes: [360, 420, 640, 750, 828, 1080, 1200, 1440, 1920],
    imageSizes: [16, 32, 48, 64, 96, 128, 160, 200, 256, 320, 384],
    remotePatterns: [
      { protocol: "https", hostname: "picsum.photos" },
      { protocol: "https", hostname: "**.public.blob.vercel-storage.com" },
      { protocol: "https", hostname: "c472808.parspack.net" },
      { protocol: "https", hostname: "**.parspack.net" },
      { protocol: "https", hostname: "petrotimes.ir" },
      { protocol: "https", hostname: "**.petrotimes.ir" },
    ],
  },
  turbopack: {
    root: path.resolve(__dirname),
  },
  serverExternalPackages: ["sharp"],
  outputFileTracingIncludes: {
    "/api/img": ["./node_modules/@img/**/*"],
    "/api/admin/media/upload": ["./node_modules/@img/**/*"],
    "/api/newsroom-webhook": ["./node_modules/@img/**/*"],
    "/api/admin/integrations/newsroom": ["./node_modules/@img/**/*"],
  },
  experimental: {
    // admin video uploads can be up to 100MB (multipart overhead included)
    proxyClientMaxBodySize: "120mb",
    optimizePackageImports: ["lucide-react", "date-fns"],
  },
  async headers() {
    return [
      {
        source: "/:all*(svg|jpg|jpeg|png|webp|avif|gif|ico|woff|woff2)",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        source: "/:path*",
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
