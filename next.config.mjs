import webpack from "webpack";

const mode = process.env.BUILD_MODE ?? "standalone";
console.log("[Next] build mode", mode);

const disableChunk = !!process.env.DISABLE_CHUNK || mode === "export";
console.log("[Next] build with chunk: ", !disableChunk);

const phoneOnly = process.env.NEXTCHAT_PHONE_ONLY === "1";
/** @type {import('next').NextConfig} */
const nextConfig = {
  // Embed only a non-secret policy bit. Proxy and route functions must agree
  // even when they have different runtime environments on Netlify.
  env: { PHONE_CHECK_ONLY_BUILD: phoneOnly ? "1" : "0" },
  webpack(config) {
    config.module.rules.push({
      test: /\.svg$/,
      use: ["@svgr/webpack"],
    });

    if (disableChunk) {
      config.plugins.push(
        new webpack.optimize.LimitChunkCountPlugin({ maxChunks: 1 }),
      );
    }

    config.resolve.fallback = {
      child_process: false,
    };

    return config;
  },
  output: mode,
  images: {
    unoptimized: mode === "export",
  },
  experimental: {
    forceSwcTransforms: true,
  },
};

// No external rewrites or cross-origin APIs in the private two-user build.
if (mode !== "export") {
  if (phoneOnly) {
    nextConfig.redirects = async () => [
      { source: "/", destination: "/mobile-check.html", permanent: false },
    ];
  }
  nextConfig.headers = async () => [
    {
      source: "/:path*",
      headers: [
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" },
        {
          key: "Content-Security-Policy",
          value: [
            "default-src 'self'",
            "base-uri 'none'",
            "object-src 'none'",
            "frame-ancestors 'none'",
            "form-action 'self'",
            "connect-src 'self'",
            "frame-src 'none'",
            "img-src 'self' data: blob:",
            "media-src 'self' blob: data:",
            "worker-src 'self' blob:",
            "font-src 'self' data:",
            "style-src 'self' 'unsafe-inline'",
            "script-src 'self' 'unsafe-inline'" +
              (process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""),
            "script-src-attr 'none'",
          ].join("; "),
        },
      ],
    },
  ];
}

export default nextConfig;
