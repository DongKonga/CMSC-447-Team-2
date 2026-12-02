import { useState, useRef, useEffect } from "react"

// Individual imports for each Map, Chart and Calcite component
import "@arcgis/map-components/components/arcgis-expand"
import "@arcgis/map-components/components/arcgis-legend"
import "@arcgis/map-components/components/arcgis-map"
import "@arcgis/map-components/components/arcgis-popup"
import "@arcgis/map-components/components/arcgis-search"
import "@arcgis/map-components/components/arcgis-zoom"
import "@arcgis/charts-components/components/arcgis-chart"
import "@esri/calcite-components/components/calcite-dropdown"
import "@esri/calcite-components/components/calcite-dropdown-group"
import "@esri/calcite-components/components/calcite-dropdown-item"
import "@esri/calcite-components/components/calcite-shell"
import "@esri/calcite-components/components/calcite-navigation"
import "@esri/calcite-components/components/calcite-navigation-logo"
import "@esri/calcite-components/components/calcite-navigation-user"
import "@esri/calcite-components/components/calcite-action"

// Import modules and types from the SDK's core API
import CustomContent from "@arcgis/core/popup/content/CustomContent.js"
import Graphic from "@arcgis/core/Graphic.js"
import Point from "@arcgis/core/geometry/Point.js"
import PopupTemplate from "@arcgis/core/PopupTemplate.js"
import SimpleMarkerSymbol from "@arcgis/core/symbols/SimpleMarkerSymbol.js"
import SimpleLineSymbol from "@arcgis/core/symbols/SimpleLineSymbol.js"

// Auth and Login components (Simple username/password login)
import { authService } from "./auth/authService"
import { LoginPage } from "./login/LoginPage"

// Inspection Report Component
import { InspectionReport } from "./inspection/InspectionReport"

// Reports Archive Component
import { ReportsArchive } from "./archive/ReportsArchive"

// Admin Control Component
import { AdminControl } from "./admin/AdminControl"

export function App() {
  const [currentUser, setCurrentUser] = useState(() =>
    authService.getCurrentUser()
  )
  const [sessionNotice, setSessionNotice] = useState("")
  const [navHeading, setNavHeading] = useState("")
  const [navDescription, setNavDescription] = useState("")
  const mapRef = useRef(null)

  // Route/view handling: check if opened with ?view=inspection | archive | admin
  const [viewMode, setViewMode] = useState(() => {
    const params = new URLSearchParams(window.location.search)
    return params.get("view") || "map"
  })

  // Continuously validate active session against PostgreSQL so deleted or demoted
  // accounts lose access immediately (even with Remember Me enabled or open tabs).
  useEffect(() => {
    const handleInvalidated = (e) => {
      setCurrentUser(null)
      setSessionNotice(
        e?.detail ||
          "Your account is no longer active or your session expired. Please log in again."
      )
    }

    const handleStorageSync = (e) => {
      if (e.key === "umbc_hydro_gis_session" && !e.newValue) {
        setCurrentUser(null)
      }
    }

    window.addEventListener("umbc-session-invalidated", handleInvalidated)
    window.addEventListener("storage", handleStorageSync)

    return () => {
      window.removeEventListener("umbc-session-invalidated", handleInvalidated)
      window.removeEventListener("storage", handleStorageSync)
    }
  }, [])

  useEffect(() => {
    if (!currentUser) return

    let cancelled = false
    const checkSession = async () => {
      const verified = await authService.verifySession()
      if (cancelled) return
      if (!verified) {
        setCurrentUser(null)
        return
      }
      if (
        verified.role !== currentUser.role ||
        verified.displayName !== currentUser.displayName
      ) {
        setCurrentUser(verified)
      }
    }

    checkSession()

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === "visible") {
        checkSession()
      }
    }

    window.addEventListener("focus", checkSession)
    document.addEventListener("visibilitychange", handleVisibilityOrFocus)
    const intervalId = setInterval(checkSession, 10000)

    return () => {
      cancelled = true
      window.removeEventListener("focus", checkSession)
      document.removeEventListener("visibilitychange", handleVisibilityOrFocus)
      clearInterval(intervalId)
    }
  }, [currentUser?.username, currentUser?.token, viewMode])

  const handleLogout = () => {
    authService.logout()
    setSessionNotice("")
    setCurrentUser(null)
  }

  const clearViewParams = () => {
    const url = new URL(window.location.href)
    url.searchParams.delete("view")
    url.searchParams.delete("bmpId")
    window.history.pushState({}, "", url.pathname)
    setViewMode("map")
  }

  // Redirect to map if currentUser loses permission for the current viewMode
  useEffect(() => {
    if (!currentUser) return
    if (viewMode === "admin" && currentUser.role !== "admin") {
      clearViewParams()
    } else if (
      (viewMode === "inspection" || viewMode === "archive") &&
      currentUser.role === "user"
    ) {
      clearViewParams()
    }
  }, [currentUser?.role, viewMode])

  // If not authenticated, render simplified username/password login page
  if (!currentUser) {
    return (
      <LoginPage
        sessionNotice={sessionNotice}
        onLoginSuccess={(user) => {
          setSessionNotice("")
          setCurrentUser(user)
        }}
      />
    )
  }

  // If admin control requested, render AdminControl (Admin role only)
  if (viewMode === "admin" && currentUser?.role === "admin") {
    return <AdminControl currentUser={currentUser} onBackToMap={clearViewParams} />
  }

  // If inspection view requested (e.g. redirected or new tab), render InspectionReport
  if (viewMode === "inspection" && currentUser?.role !== "user") {
    return <InspectionReport currentUser={currentUser} onBackToMap={clearViewParams} />
  }

  // If reports archive view requested, render ReportsArchive
  if (viewMode === "archive" && currentUser?.role !== "user") {
    return <ReportsArchive currentUser={currentUser} onBackToMap={clearViewParams} />
  }

  const handleViewReady = async (event) => {
    const viewElement = event.target

    // Use metadata from the Web Map to populate the header
    const map = viewElement.map
    const portalItem = map.portalItem
    const title = portalItem?.title ? portalItem.title : "Stormwater GIS"
    const description = portalItem?.description
      ? portalItem.description
      : "CMSC 447 Section 5 Team 2"

    setNavHeading(title)
    setNavDescription(description)

    await map.loadAll()

    const bmpLayer = map.allLayers.find((layer) => layer.title === "BMP Database")
    const bmpLayerIcons = map.allLayers.find(
      (layer) => layer.title === "BMP Database - Icons"
    )

    // Create Popup Button: Conduct Inspection Report (re-evaluates live session role)
    const inspectionReportButtonContent = new CustomContent({
      creator: (event) => {
        const liveUser = authService.getCurrentUser()
        if (!liveUser || liveUser.role === "user") {
          return document.createElement("span")
        }

        const graphic = event.graphic || event
        const attributes = graphic.attributes || {}

        const button = document.createElement("calcite-button")
        button.textContent = "Conduct Inspection Report"
        button.width = "full"
        button.scale = "l"
        button.appearance = "solid"
        button.round = "true"
        button.style.marginTop = "12px"
        button.style.setProperty("--calcite-font-weight-normal", "bold")
        button.style.setProperty("--calcite-button-corner-radius", "7px")

        button.addEventListener("click", () => {
          const currentSessionUser = authService.getCurrentUser()
          if (!currentSessionUser || currentSessionUser.role === "user") {
            return
          }
          const bmpId = attributes.BMP_ID || attributes.Facility_N || "BMP"
          // Store both general active BMP and keyed BMP attributes so concurrent tabs never overwrite each other
          sessionStorage.setItem("active_inspection_bmp", JSON.stringify(attributes))
          sessionStorage.setItem("active_inspection_bmp_" + bmpId, JSON.stringify(attributes))

          // Open inspection form in a new tab as requested
          const targetUrl = `${window.location.origin}${window.location.pathname}?view=inspection&bmpId=${encodeURIComponent(bmpId)}`
          window.open(targetUrl, "_blank")
        })

        return button
      },
    })

    const setupLayerPopup = (layer) => {
      if (!layer) return

      layer.outFields = ["*"]

      layer.popupTemplate = new PopupTemplate({
        title: layer.popupTemplate?.title || "{BMP ID}",
        content: layer.popupTemplate?.content || "{*}",
      })

      // Completely omit "Conduct Inspection" button for normal users
      if (currentUser?.role !== "user") {
        if (Array.isArray(layer.popupTemplate.content)) {
          layer.popupTemplate.content.push(inspectionReportButtonContent)
        } else {
          layer.popupTemplate.content = [
            { type: "fields" },
            inspectionReportButtonContent,
          ]
        }
      }
    }

    if (bmpLayer) setupLayerPopup(bmpLayer)
    if (bmpLayerIcons) setupLayerPopup(bmpLayerIcons)

    if (!bmpLayer && !bmpLayerIcons) {
      console.warn("BMP Database layer not found...")
    }
  }

  return (
    // The Shell component is used as a layout for this template
    <calcite-shell content-behind>
      <calcite-navigation slot="header">
        {/* Heading and description dynamically populated */}
        <calcite-navigation-logo
          heading={navHeading}
          description={navDescription}
          heading-level="1"
          slot="logo"
        ></calcite-navigation-logo>

        <calcite-dropdown slot="user" placement="bottom-end">
          <calcite-navigation-user
            slot="trigger"
            full-name={currentUser?.displayName ? currentUser.displayName : ""}
            username={currentUser?.username ? "@" + currentUser.username : ""}
            // TODO: Change this to reflect permissions color scheme
            style={{
              "--calcite-avatar-background-color": "#0374b0"
            }}
          ></calcite-navigation-user>

          <calcite-dropdown-group selection-mode="none">
            
            {/* View Past Reports: completely removed for normal users (only visible to Admin & Employee) */}
            {currentUser?.role !== "user" && (
              <calcite-dropdown-item
                icon-start="files"
                onClick={() => {
                  const url = new URL(window.location.href)
                  url.searchParams.set("view", "archive")
                  window.history.pushState({}, "", `${url.pathname}?${url.searchParams.toString()}`)
                  setViewMode("archive")
                }}
              >
                View Past Reports
              </calcite-dropdown-item>
            )}

            {/* Admin Control: ONLY visible to Admin users, positioned under user dropdown menu */}
            {currentUser?.role === "admin" && (
              <calcite-dropdown-item
                icon-start="premium-content-user-credit"
                onClick={() => {
                  const url = new URL(window.location.href)
                  url.searchParams.set("view", "admin")
                  window.history.pushState({}, "", `${url.pathname}?${url.searchParams.toString()}`)
                  setViewMode("admin")
                }}
              >
                Admin Control
              </calcite-dropdown-item>
            )}

            <calcite-dropdown-item
              icon-start="sign-out"
              onClick={handleLogout}
            >
              Log Out
            </calcite-dropdown-item>
          </calcite-dropdown-group>
        </calcite-dropdown>
      </calcite-navigation>

      {/* The Map component fits to the size of the parent element  */}
      {/* The basemap, extent, zoom and more are provided by the Web Map (item-id) */}
      <arcgis-map
        item-id="764b68e81e2449fd87136908af258c24"
        popup-component-enabled
        onarcgisViewReadyChange={handleViewReady}
      >
        <arcgis-popup slot="popup" hide-feature-navigation></arcgis-popup>
        <arcgis-zoom slot="bottom-right" />
        <arcgis-search slot="top-left" />
        <arcgis-expand slot="top-right">
          <arcgis-legend></arcgis-legend>
        </arcgis-expand>
      </arcgis-map>
    </calcite-shell>
  )
}
