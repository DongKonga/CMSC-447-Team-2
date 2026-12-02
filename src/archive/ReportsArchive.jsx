import React, { useState, useEffect, useMemo } from "react";
import { getAllReports, getReportById, getApiBase } from "../inspection/reportStorage";
import { authService } from "../auth/authService";
import { generateInspectionPDF, formatDateToMMDDYYYY } from "../inspection/pdfGenerator";
import { CHECKLIST_CATEGORIES } from "../inspection/checklistData";
import { PdfCanvasViewer } from "./PdfCanvasViewer";
import "./ReportsArchive.css";

/**
 * Normalizes any status identifier or text into "pass" | "repair" | "fail".
 * Handles CBLP verification keys ("functioning", "maintenance_required", "downgrade"),
 * API status values ("Pass", "Needs Repair", "Fail"),
 * and fallback variants ("failed", "maintenance_needed", etc.).
 */
export function getReportStatusKey(status) {
  if (!status) return "pass";
  const s = String(status).trim().toLowerCase();
  if (
    s === "fail" ||
    s === "failed" ||
    s === "downgrade" ||
    s.includes("fail") ||
    s.includes("downgrade")
  ) {
    return "fail";
  }
  if (
    s === "needs repair" ||
    s === "maintenance_required" ||
    s === "maintenance_needed" ||
    s === "repair" ||
    s.includes("repair") ||
    s.includes("maintenance")
  ) {
    return "repair";
  }
  return "pass";
}

export function ReportsArchive({ onBackToMap, currentUser }) {
  const [reports, setReports] = useState([]);
  const [isLoading, setIsLoading] = useState(true);

  // Search, Filter, Sort state
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all"); // "all" | "functioning" | "maintenance_needed" | "failed"
  const [dateFilter, setDateFilter] = useState("");
  const [sortBy, setSortBy] = useState("date-desc"); // "date-desc" | "date-asc" | "bmp-asc"

  // PDF Modal Viewer state
  const [activePdfUrl, setActivePdfUrl] = useState(null);
  const [activePdfBlob, setActivePdfBlob] = useState(null);
  const [activeReport, setActiveReport] = useState(null);
  const [isGeneratingPdfModal, setIsGeneratingPdfModal] = useState(false);

  // Load reports from unified storage on mount
  useEffect(() => {
    loadArchiveReports();
  }, []);

  const loadArchiveReports = async () => {
    setIsLoading(true);
    try {
      const data = await getAllReports();
      setReports(data || []);
    } catch (err) {
      console.error("Failed to load archive reports:", err);
    } finally {
      setIsLoading(false);
    }
  };

  // Status Counts
  const counts = useMemo(() => {
    const res = { all: reports.length, pass: 0, repair: 0, fail: 0 };
    for (const r of reports) {
      const key = getReportStatusKey(r.verificationStatus || r.status || r.rawStatus);
      if (key === "pass") res.pass++;
      else if (key === "repair") res.repair++;
      else if (key === "fail") res.fail++;
    }
    // Backward compatibility aliases
    res.functioning = res.pass;
    res.maintenance_needed = res.repair;
    res.failed = res.fail;
    return res;
  }, [reports]);

  // Filtered and Sorted reports
  const filteredReports = useMemo(() => {
    let result = [...reports];

    // 1. Search Query (BMP ID, Facility, Inspector, Notes, Project, Status, Date)
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      result = result.filter((r) => {
        const bmp = (r.bmpId || "").toLowerCase();
        const facility = (r.facilityType || "").toLowerCase();
        const inspector = (r.inspector || r.inspectorName || "").toLowerCase();
        const project = (r.formData?.projectName || "").toLowerCase();
        const category = (r.categoryTitle || r.category || "").toLowerCase();
        const notes = (
          (r.conditionNotes || "") +
          " " +
          (r.repairsNeeded || "") +
          " " +
          (r.formData?.generalNotes || "") +
          " " +
          (r.formData?.actionNotes || "")
        ).toLowerCase();
        const statusKey = getReportStatusKey(r.verificationStatus || r.status || r.rawStatus);
        const statusWords =
          statusKey === "pass"
            ? "pass functioning"
            : statusKey === "repair"
            ? "needs repair maintenance required"
            : "fail failed downgrade";
        const dateStr = (r.date || "").toLowerCase();
        const formattedDate = formatDateToMMDDYYYY(r.date || r.savedAt).toLowerCase();

        return (
          bmp.includes(q) ||
          facility.includes(q) ||
          inspector.includes(q) ||
          project.includes(q) ||
          category.includes(q) ||
          notes.includes(q) ||
          statusWords.includes(q) ||
          dateStr.includes(q) ||
          formattedDate.includes(q)
        );
      });
    }

    // 2. Status Filter
    if (statusFilter !== "all") {
      result = result.filter((r) => {
        const key = getReportStatusKey(r.verificationStatus || r.status || r.rawStatus);
        if (statusFilter === "pass" || statusFilter === "functioning") return key === "pass";
        if (
          statusFilter === "repair" ||
          statusFilter === "maintenance_needed" ||
          statusFilter === "maintenance_required"
        )
          return key === "repair";
        if (statusFilter === "fail" || statusFilter === "failed") return key === "fail";
        return true;
      });
    }

    // 3. Date Filter (exact match or partial, robust across date formats)
    if (dateFilter) {
      result = result.filter((r) => {
        if (!r.date && !r.savedAt) return false;
        if (r.date && r.date.startsWith(dateFilter)) return true;
        if (r.savedAt && r.savedAt.startsWith(dateFilter)) return true;
        try {
          const d = new Date(r.date || r.savedAt);
          if (!isNaN(d.getTime())) {
            const yyyy = d.getFullYear();
            const mm = String(d.getMonth() + 1).padStart(2, "0");
            const dd = String(d.getDate()).padStart(2, "0");
            if (`${yyyy}-${mm}-${dd}` === dateFilter) return true;
          }
        } catch (_) {}
        return false;
      });
    }

    // 4. Sorting (uses the inspection date on the file: formData.date or date)
    result.sort((a, b) => {
      const getFileDate = (item) => {
        const dStr = item.formData?.date || item.date;
        if (dStr) {
          if (/^\d{4}-\d{2}-\d{2}$/.test(dStr)) {
            const [y, m, d] = dStr.split("-").map(Number);
            return new Date(y, m - 1, d).getTime();
          }
          if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(dStr)) {
            const [m, d, y] = dStr.split("/").map(Number);
            return new Date(y, m - 1, d).getTime();
          }
          const parsed = new Date(dStr).getTime();
          if (!isNaN(parsed)) return parsed;
        }
        // Fallback to savedAt only if no inspection date is on the file
        if (item.savedAt) {
          const parsed = new Date(item.savedAt).getTime();
          if (!isNaN(parsed)) return parsed;
        }
        return 0;
      };

      const getSaveTime = (item) => {
        if (item.savedAt) {
          const t = new Date(item.savedAt).getTime();
          if (!isNaN(t)) return t;
        }
        return 0;
      };

      if (sortBy === "date-desc") {
        const diff = getFileDate(b) - getFileDate(a);
        if (diff !== 0) return diff;
        return getSaveTime(b) - getSaveTime(a);
      }
      if (sortBy === "date-asc") {
        const diff = getFileDate(a) - getFileDate(b);
        if (diff !== 0) return diff;
        return getSaveTime(a) - getSaveTime(b);
      }
      if (sortBy === "bmp-asc") {
        return (a.bmpId || "").localeCompare(b.bmpId || "", undefined, {
          numeric: true,
          sensitivity: "base",
        });
      }
      return 0;
    });

    return result;
  }, [reports, searchQuery, statusFilter, dateFilter, sortBy]);

  // Helper to resolve or generate a PDF Blob for a report
  const resolvePdfBlob = async (report) => {
    // 1. If the report already has a binary blob stored in memory
    if (report.pdfBlob) {
      if (report.pdfBlob instanceof Blob) return report.pdfBlob;
      return new Blob([report.pdfBlob], { type: "application/pdf" });
    }

    // 2. If the report has a backend PDF URL or backend ID, fetch directly from central storage (for iPad / cross-device access)
    const backendId = report.backendReportId || (report.id && String(report.id).startsWith("backend-") ? report.id.replace("backend-", "") : null);
    const pdfFetchUrl = report.pdfUrl || (backendId ? `${getApiBase()}/api/v1/inspections/${backendId}/pdf` : null);
    if (pdfFetchUrl) {
      try {
        const res = await fetch(pdfFetchUrl, {
          headers: { ...authService.getAuthHeaders() },
        });
        if (authService.handleUnauthorizedResponse(res)) {
          throw new Error("Session expired.");
        }
        if (res.ok) {
          return await res.blob();
        }
      } catch (err) {
        console.warn("Could not fetch PDF from central backend storage, trying fallback:", err);
      }
    }

    // 3. Try retrieving full record from IndexedDB by ID
    if (report.id) {
      const fullRecord = await getReportById(report.id);
      if (fullRecord?.pdfBlob) {
        if (fullRecord.pdfBlob instanceof Blob) return fullRecord.pdfBlob;
        return new Blob([fullRecord.pdfBlob], { type: "application/pdf" });
      }
    }

    // 4. Otherwise, dynamically reconstruct PDF using pdfGenerator
    const bmpData = report.bmpData || {
      BMP_ID: report.bmpId || "BMP-UNKNOWN",
      Facility_T: report.facilityType || "Stormwater Facility",
    };
    const category = CHECKLIST_CATEGORIES[report.category] || CHECKLIST_CATEGORIES.vegetated;
    const formData = report.formData || {
      date: report.date || new Date().toISOString().split("T")[0],
      inspectorName: report.inspector || "Inspector",
      verificationStatus: report.verificationStatus || "functioning",
    };
    const photos = report.photos || [];

    const pdfBytes = await generateInspectionPDF({
      bmpData,
      category,
      formData,
      photos,
    });
    return new Blob([pdfBytes], { type: "application/pdf" });
  };

  // Open PDF Modal Preview
  const handleOpenPdfPreview = async (report) => {
    setIsGeneratingPdfModal(true);
    setActiveReport(report);
    try {
      const blob = await resolvePdfBlob(report);
      const url = URL.createObjectURL(blob);
      setActivePdfBlob(blob);
      setActivePdfUrl(url);
    } catch (err) {
      console.error("Failed to render PDF preview:", err);
      alert("Unable to load PDF preview. Please try again.");
      setActiveReport(null);
    } finally {
      setIsGeneratingPdfModal(false);
    }
  };

  // Close PDF Modal Preview
  const handleClosePdfPreview = () => {
    if (activePdfUrl) {
      URL.revokeObjectURL(activePdfUrl);
    }
    setActivePdfUrl(null);
    setActivePdfBlob(null);
    setActiveReport(null);
  };

  // Download PDF (uses attachment + application/octet-stream so iPadOS Safari saves to Files)
  const handleDownloadPdf = async (e, report) => {
    e.stopPropagation();
    const safeBmp = (report.bmpId || "Report").replace(/[^a-zA-Z0-9_-]/g, "_");
    const fileName = `Inspection_${safeBmp}_${report.date || "Report"}.pdf`;

    const triggerOctetBlobDownload = (blob) => {
      const downloadBlob = new Blob([blob], { type: "application/octet-stream" });
      const url = URL.createObjectURL(downloadBlob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    };

    try {
      const backendId =
        report.backendReportId ||
        (report.id && String(report.id).startsWith("backend-")
          ? String(report.id).replace("backend-", "")
          : null);
      const sessionUser = authService.getCurrentUser();

      if (
        backendId &&
        report.hasPdf &&
        sessionUser?.token &&
        !sessionUser.token.startsWith("offline-")
      ) {
        const directDownloadUrl = `${getApiBase()}/api/v1/inspections/${encodeURIComponent(
          backendId
        )}/pdf?download=true&token=${encodeURIComponent(sessionUser.token)}`;
        const a = document.createElement("a");
        a.href = directDownloadUrl;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        return;
      }

      if (activeReport?.id === report.id && activePdfBlob) {
        triggerOctetBlobDownload(activePdfBlob);
        return;
      }

      const blob = await resolvePdfBlob(report);
      triggerOctetBlobDownload(blob);
    } catch (err) {
      console.error("Failed to download PDF:", err);
      alert("Could not download PDF. Please try again.");
    }
  };

  // Render Status Badge
  const renderStatusBadge = (status) => {
    const key = getReportStatusKey(status);
    if (key === "pass") {
      return (
        <span className="archive-status-badge status-pass">
          Pass
        </span>
      );
    }
    if (key === "repair") {
      return (
        <span className="archive-status-badge status-repair">
          Needs Repair
        </span>
      );
    }
    return (
      <span className="archive-status-badge status-fail">
        Fail
      </span>
    );
  };

  return (
    <div className="reports-archive-container">
      {/* ======================================================== */}
      {/* ARCHIVE NAVBAR                                            */}
      {/* ======================================================== */}
      <header className="archive-navbar">
        <div className="archive-navbar-left">
          <button
            type="button"
            className="back-to-map-btn"
            onClick={onBackToMap}
            title="Return to Campus Map"
          >
            <span className="material-symbols-outlined">arrow_back</span>
            <span>Return to Campus Map</span>
          </button>

          <div className="archive-title-wrap">
            <h1 className="archive-title">Stormwater Reports Archive</h1>
            <span className="archive-subtitle">
              CBLP Verification Inspection Records & PDF Library
            </span>
          </div>
        </div>

        <div className="archive-navbar-right">
          <div className="archive-user-tag">
            <span className="material-symbols-outlined">account_circle</span>
            <span>{currentUser?.displayName || currentUser?.username || "Inspector"}</span>
          </div>
        </div>
      </header>

      {/* ======================================================== */}
      {/* TOOLBAR: SEARCH & FILTERS                                 */}
      {/* ======================================================== */}
      <section className="archive-toolbar-section">
        <div className="archive-toolbar-top">
          {/* Search Box */}
          <div className="archive-search-box">
            <span className="material-symbols-outlined search-icon">search</span>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by BMP ID, facility name, inspector..."
              className="archive-search-input"
            />
            {searchQuery && (
              <button
                type="button"
                className="clear-search-btn"
                onClick={() => setSearchQuery("")}
                title="Clear search"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            )}
          </div>

          {/* Date Picker Filter */}
          <div className="archive-date-filter-wrap">
            <span className="material-symbols-outlined date-icon">calendar_month</span>
            <input
              type="date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              className="archive-date-input"
              title="Filter by Inspection Date"
            />
            {dateFilter && (
              <button
                type="button"
                className="clear-date-btn"
                onClick={() => setDateFilter("")}
                title="Clear date filter"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            )}
          </div>

          {/* Sort Dropdown */}
          <div className="archive-sort-wrap">
            <label htmlFor="sort-select" className="sort-label">Sort:</label>
            <select
              id="sort-select"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              className="archive-sort-select"
            >
              <option value="date-desc">Newest First</option>
              <option value="date-asc">Oldest First</option>
              <option value="bmp-asc">BMP ID (A-Z)</option>
            </select>
          </div>
        </div>

        {/* Status Filter Tabs */}
        <div className="archive-status-tabs">
          <button
            type="button"
            className={`status-tab ${statusFilter === "all" ? "active" : ""}`}
            onClick={() => setStatusFilter("all")}
          >
            All Reports ({counts.all})
          </button>
          <button
            type="button"
            className={`status-tab tab-pass ${statusFilter === "pass" || statusFilter === "functioning" ? "active" : ""}`}
            onClick={() => setStatusFilter("pass")}
          >
            Pass ({counts.pass})
          </button>
          <button
            type="button"
            className={`status-tab tab-repair ${statusFilter === "repair" || statusFilter === "maintenance_needed" ? "active" : ""}`}
            onClick={() => setStatusFilter("repair")}
          >
            Needs Repair ({counts.repair})
          </button>
          <button
            type="button"
            className={`status-tab tab-fail ${statusFilter === "fail" || statusFilter === "failed" ? "active" : ""}`}
            onClick={() => setStatusFilter("fail")}
          >
            Fail ({counts.fail})
          </button>
        </div>
      </section>

      {/* ======================================================== */}
      {/* WORD-TEMPLATE STYLE GRID GALLERY                          */}
      {/* ======================================================== */}
      <main className="archive-content">
        <div className="archive-results-bar">
          <span className="results-count">
            Showing <strong>{filteredReports.length}</strong> of <strong>{reports.length}</strong> reports
          </span>
          {(searchQuery || statusFilter !== "all" || dateFilter) && (
            <button
              type="button"
              className="reset-filters-btn"
              onClick={() => {
                setSearchQuery("");
                setStatusFilter("all");
                setDateFilter("");
              }}
            >
              <span className="material-symbols-outlined">restart_alt</span>
              <span>Reset Filters</span>
            </button>
          )}
        </div>

        {isLoading ? (
          <div className="archive-loading-state">
            <span className="material-symbols-outlined spin-icon">progress_activity</span>
            <p>Loading archived reports...</p>
          </div>
        ) : filteredReports.length === 0 ? (
          <div className="archive-empty-state">
            <div className="empty-icon-wrap">
              <span className="material-symbols-outlined">folder_open</span>
            </div>
            {reports.length === 0 ? (
              <>
                <h3 className="empty-title">No Saved Reports in Archive</h3>
                <p className="empty-description">
                  Inspection reports will automatically appear here once completed.
                  Go to the campus map, select any stormwater facility, click <strong>"Conduct Inspection Report"</strong>,
                  and click <strong>"Save Report"</strong> or <strong>"Export to PDF"</strong>.
                </p>
                <button
                  type="button"
                  className="empty-cta-btn"
                  onClick={onBackToMap}
                >
                  <span className="material-symbols-outlined">map</span>
                  <span>Return to Campus Map</span>
                </button>
              </>
            ) : (
              <>
                <h3 className="empty-title">No Reports Match Current Filters</h3>
                <p className="empty-description">
                  Try adjusting your search terms, date, or status filter to see other archived reports.
                </p>
                <button
                  type="button"
                  className="empty-cta-btn"
                  onClick={() => {
                    setSearchQuery("");
                    setStatusFilter("all");
                    setDateFilter("");
                  }}
                >
                  <span className="material-symbols-outlined">restart_alt</span>
                  <span>Clear All Filters</span>
                </button>
              </>
            )}
          </div>
        ) : (
          <div className="template-grid">
            {filteredReports.map((report) => {
              const displayDate = formatDateToMMDDYYYY(
                report.formData?.date || report.date || report.savedAt
              );
              return (
                <article
                  key={report.id}
                  className="template-card"
                  onClick={() => handleOpenPdfPreview(report)}
                  tabIndex={0}
                  role="button"
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      handleOpenPdfPreview(report);
                    }
                  }}
                >
                  {/* Document Sheet Thumbnail (Word-Template preview) */}
                  <div className="template-sheet-preview">
                    {/* Header Banner */}
                    <div className="sheet-navy-header">
                      <span className="sheet-header-title">STORMWATER BMP REPORT</span>
                      <span className="sheet-header-code">{report.bmpId || "BMP"}</span>
                    </div>

                    {/* Simulated Document Lines */}
                    <div className="sheet-body-lines">
                      <div className="sheet-line line-wide"></div>
                      <div className="sheet-line line-mid"></div>
                      <div className="sheet-line-grid">
                        <div className="sheet-line line-short"></div>
                        <div className="sheet-line line-short"></div>
                      </div>
                      <div className="sheet-line line-full"></div>
                      <div className="sheet-line line-wide"></div>
                    </div>

                    {/* Hover Overlay */}
                    <div className="sheet-hover-overlay">
                      <div className="sheet-hover-btn">
                        <span className="material-symbols-outlined">visibility</span>
                        <span>View PDF</span>
                      </div>
                    </div>
                  </div>

                  {/* Card Metadata Footer */}
                  <div className="template-card-footer">
                    <div className="card-top-row">
                      <h3 className="card-bmp-id" title={report.bmpId}>
                        {report.bmpId || "BMP Practice"}
                      </h3>
                      {renderStatusBadge(report.verificationStatus)}
                    </div>

                    <p className="card-facility-type" title={report.facilityType}>
                      {report.facilityType || "Stormwater Facility"}
                    </p>

                    <div className="card-meta-row">
                      <div className="meta-item">
                        <span className="material-symbols-outlined">calendar_today</span>
                        <span>{displayDate}</span>
                      </div>
                      <div className="meta-item">
                        <span className="material-symbols-outlined">person</span>
                        <span title={report.inspector || "Inspector"}>
                          {report.inspector || "Inspector"}
                        </span>
                      </div>
                    </div>

                    {/* Card Actions */}
                    <div className="card-action-bar">
                      <button
                        type="button"
                        className="card-action-btn view-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenPdfPreview(report);
                        }}
                      >
                        <span className="material-symbols-outlined">visibility</span>
                        <span>View PDF</span>
                      </button>
                      <button
                        type="button"
                        className="card-action-btn download-btn"
                        onClick={(e) => handleDownloadPdf(e, report)}
                        title="Download PDF"
                      >
                        <span className="material-symbols-outlined">download</span>
                        <span>Download</span>
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>

      {/* ======================================================== */}
      {/* INTERACTIVE PDF MODAL VIEWER                              */}
      {/* ======================================================== */}
      {(activePdfBlob || activePdfUrl || isGeneratingPdfModal) && (
        <div className="archive-modal-overlay" onClick={handleClosePdfPreview}>
          <div
            className="archive-modal-dialog"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
          >
            <div className="archive-modal-header">
              <div className="archive-modal-title-box">
                <span className="material-symbols-outlined title-icon">picture_as_pdf</span>
                <div>
                  <h2 className="archive-modal-title">
                    {activeReport?.bmpId || "Inspection Report"} — PDF Preview
                  </h2>
                  <span className="archive-modal-subtitle">
                    {activeReport?.facilityType} &bull; Inspected {formatDateToMMDDYYYY(activeReport?.date)} &bull; {activeReport?.inspector || "Inspector"}
                  </span>
                </div>
              </div>

              <div className="archive-modal-actions">
                {activePdfUrl && (
                  <button
                    type="button"
                    className="modal-action-btn modal-open-tab-btn"
                    onClick={() => window.open(activePdfUrl, "_blank")}
                    title="Open full-screen in new tab"
                  >
                    <span className="material-symbols-outlined">open_in_new</span>
                    <span>Open</span>
                  </button>
                )}
                {activeReport && (
                  <button
                    type="button"
                    className="modal-action-btn modal-download-btn"
                    onClick={(e) => handleDownloadPdf(e, activeReport)}
                  >
                    <span className="material-symbols-outlined">download</span>
                    <span>Download PDF</span>
                  </button>
                )}
                <button
                  type="button"
                  className="modal-close-btn"
                  onClick={handleClosePdfPreview}
                  title="Close preview"
                >
                  <span className="material-symbols-outlined">close</span>
                </button>
              </div>
            </div>

            <div className="archive-modal-body">
              {isGeneratingPdfModal ? (
                <div className="modal-loading-box">
                  <span className="material-symbols-outlined spin-icon">progress_activity</span>
                  <p>Rendering inspection document...</p>
                </div>
              ) : activePdfBlob ? (
                <PdfCanvasViewer
                  pdfBlob={activePdfBlob}
                  fallbackUrl={activePdfUrl}
                />
              ) : activePdfUrl ? (
                <iframe
                  src={activePdfUrl}
                  title="Inspection Report PDF"
                  className="pdf-iframe-viewer"
                />
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
