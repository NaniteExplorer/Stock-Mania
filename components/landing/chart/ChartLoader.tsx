"use client";

/**
 * Client-only entry for the analysis chart. `ssr:false` is allowed here because
 * this is a Client Component (node_modules/next/dist/docs/01-app/02-guides/lazy-loading.md);
 * the canvas library never runs on the server and lands in its own chunk.
 */
import dynamic from "next/dynamic";
import c from "./chart.module.css";

const ChartLoader = dynamic(() => import("./AnalysisChart"), {
  ssr: false,
  loading: () => <div className={c.loading} aria-hidden="true" />,
});

export default ChartLoader;
