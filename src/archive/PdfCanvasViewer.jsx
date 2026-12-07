import React, { useEffect, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

/**
 * Cross-platform multi-page PDF viewer built on pdf.js canvases.
 * Fixes iOS/iPadOS Safari's limitation where <iframe src="blob:..."> only renders page 1.
 */
export function PdfCanvasViewer({ pdfBlob, fallbackUrl }) {
  const scrollContainerRef = useRef(null);
  const pagesHostRef = useRef(null);
  const [numPages, setNumPages] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [isRendering, setIsRendering] = useState(true);
  const [renderError, setRenderError] = useState(null);
  const [containerWidth, setContainerWidth] = useState(0);

  // Track container width changes (e.g. iPad rotation) so pages re-fit cleanly
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;

    const updateWidth = () => {
      const w = el.clientWidth;
      if (w > 0) {
        setContainerWidth((prev) => (Math.abs(prev - w) > 24 ? w : prev));
      }
    };

    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!pdfBlob) return;

    let cancelled = false;
    let loadingTask = null;

    async function renderAllPages() {
      setIsRendering(true);
      setRenderError(null);

      try {
        const buffer =
          typeof pdfBlob.arrayBuffer === "function"
            ? await pdfBlob.arrayBuffer()
            : pdfBlob;

        if (cancelled) return;

        loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
        const pdf = await loadingTask.promise;
        if (cancelled) return;

        setNumPages(pdf.numPages);

        const host = pagesHostRef.current;
        if (!host) return;
        host.innerHTML = "";

        const scrollEl = scrollContainerRef.current;
        const availableWidth = Math.max(
          280,
          Math.min((scrollEl?.clientWidth || 840) - 40, 920)
        );
        const firstPage = await pdf.getPage(1);
        if (cancelled) return;

        const baseViewport = firstPage.getViewport({ scale: 1 });
        const fitScale = availableWidth / baseViewport.width;
        const displayScale = fitScale * zoom;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);

        for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
          if (cancelled) return;

          const page = pageNum === 1 ? firstPage : await pdf.getPage(pageNum);
          if (cancelled) return;

          const cssViewport = page.getViewport({ scale: displayScale });
          const pixelViewport = page.getViewport({ scale: displayScale * dpr });

          const pageWrapper = document.createElement("div");
          pageWrapper.className = "pdf-canvas-page-card";

          const pageLabel = document.createElement("div");
          pageLabel.className = "pdf-canvas-page-label";
          pageLabel.textContent = `Page ${pageNum} of ${pdf.numPages}`;
          pageWrapper.appendChild(pageLabel);

          const canvas = document.createElement("canvas");
          canvas.className = "pdf-canvas-page";
          canvas.width = Math.floor(pixelViewport.width);
          canvas.height = Math.floor(pixelViewport.height);
          canvas.style.width = `${Math.floor(cssViewport.width)}px`;
          canvas.style.height = `${Math.floor(cssViewport.height)}px`;

          const ctx = canvas.getContext("2d");
          pageWrapper.appendChild(canvas);
          host.appendChild(pageWrapper);

          await page.render({
            canvasContext: ctx,
            viewport: pixelViewport,
          }).promise;
        }
      } catch (err) {
        if (!cancelled) {
          console.warn("Canvas PDF rendering fell back to native iframe:", err);
          setRenderError(err?.message || "Failed to render PDF pages");
        }
      } finally {
        if (!cancelled) {
          setIsRendering(false);
        }
      }
    }

    renderAllPages();

    return () => {
      cancelled = true;
      if (loadingTask && typeof loadingTask.destroy === "function") {
        loadingTask.destroy().catch(() => {});
      }
    };
  }, [pdfBlob, zoom, containerWidth]);

  if (renderError && fallbackUrl) {
    return (
      <iframe
        src={fallbackUrl}
        title="Inspection Report PDF"
        className="pdf-iframe-viewer"
      />
    );
  }

  return (
    <div className="pdf-canvas-viewer-root">
      <div className="pdf-viewer-toolbar">
        <span className="pdf-page-count-badge">
          {numPages > 0 ? `${numPages} ${numPages === 1 ? "Page" : "Pages"}` : "Loading pages..."}
        </span>

        <div className="pdf-zoom-controls">
          <button
            type="button"
            className="pdf-zoom-btn"
            onClick={() => setZoom((z) => Math.max(0.6, +(z - 0.15).toFixed(2)))}
            title="Zoom out"
            aria-label="Zoom out"
          >
            <span className="material-symbols-outlined">remove</span>
          </button>
          <span className="pdf-zoom-value">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className="pdf-zoom-btn"
            onClick={() => setZoom((z) => Math.min(2.0, +(z + 0.15).toFixed(2)))}
            title="Zoom in"
            aria-label="Zoom in"
          >
            <span className="material-symbols-outlined">add</span>
          </button>
          {zoom !== 1 && (
            <button
              type="button"
              className="pdf-zoom-reset-btn"
              onClick={() => setZoom(1)}
            >
              Fit
            </button>
          )}
        </div>
      </div>

      <div className="pdf-canvas-scroll-area" ref={scrollContainerRef}>
        {isRendering && (
          <div className="pdf-rendering-banner">
            <span className="material-symbols-outlined spin-icon-sm">progress_activity</span>
            <span>Rendering all PDF pages...</span>
          </div>
        )}
        <div className="pdf-pages-stack" ref={pagesHostRef} />
      </div>
    </div>
  );
}
