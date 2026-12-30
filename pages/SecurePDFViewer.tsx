import React, { useEffect, useState, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { getNote, getBundles, getNotePDFUrl } from '../services/notesService';
import { checkAccess } from '../services/paymentService';
import authService from '../services/authService';
import { rememberCurrentPage } from '../services/postLoginRedirect';
import { jwtDecode } from 'jwt-decode';
import { computeRenderGeometry } from '../services/pdfRenderGeometry';
import { drawCanvasWatermark } from '../services/pdfWatermark';
import { isContinuousViewerEnabled } from '../services/viewerConfig';
import ViewerWatermark from '../components/ViewerWatermark';
import ContinuousPages, { ContinuousPagesHandle } from '../components/ContinuousPages';
import { createScreenTimeTracker, sendHeartbeat } from '../services/screenTime';
import { createRangeLoader, RangeLoader } from '../services/pdfRangeLoader';

// Phones: under 640 px wide, or a touch-first device. The status bar is not rendered there (the watermark layers carry the email).
const isPhoneViewer = () =>
  window.innerWidth < 640 || (typeof window.matchMedia === 'function' && Boolean(window.matchMedia('(pointer: coarse)')?.matches));

const TAMPER_MESSAGE = 'This viewer was closed because the page was modified.';

// Short per-session label for the second watermark: the first 8 characters of the viewer token id.
const sessionIdFromUrl = (url: string): string => {
  try {
    const token = new URL(url).searchParams.get('token');
    const jti = token ? (jwtDecode(token) as any).jti : '';
    if (typeof jti === 'string' && jti) return jti.replace(/-/g, '').slice(0, 8);
  } catch (e) {
    // fall through to a random id
  }
  const bytes = new Uint8Array(4);
  (globalThis.crypto || (window as any).crypto).getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
};

const SecurePDFViewer: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [note, setNote] = useState<any>(null);
    const [relatedBundle, setRelatedBundle] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [phone, setPhone] = useState(isPhoneViewer);
  useEffect(() => {
    const onResize = () => setPhone(isPhoneViewer());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const [hasAccess, setHasAccess] = useState(false);
  const [pdfUrl, setPdfUrl] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [scale, setScale] = useState(1.2);
  const [rotation, setRotation] = useState(0);
  const [rendering, setRendering] = useState(false);
  const [error, setError] = useState('');
  const [dpr, setDpr] = useState(() => window.devicePixelRatio || 1);
  const [sessionId, setSessionId] = useState('');
  const [loadProgress, setLoadProgress] = useState<number | null>(null);
  const rangeLoaderRef = useRef<RangeLoader | null>(null);
  const retriesRef = useRef(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // Continuous vertical scroll is the default; see services/viewerConfig.ts for the rollback switch.
  const continuous = isContinuousViewerEnabled();
  const [docVersion, setDocVersion] = useState(0);
  const [pageDraft, setPageDraft] = useState<string | null>(null);
  const pagesRef = useRef<ContinuousPagesHandle>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const pdfDocRef = useRef<any>(null);
  const loadingTaskRef = useRef<any>(null);
  const renderTaskRef = useRef<any>(null);
  const renderSeqRef = useRef(0);
  const retryTimerRef = useRef<any>(null);
  const unmountedRef = useRef(false);
  const renderedRef = useRef(false);
  const printingRef = useRef(false);
  const userZoomedRef = useRef(false);
  const fitRef = useRef<() => void>(() => {});

  const user = authService.getStoredUser();
  const token = authService.getToken();

  useEffect(() => {
    loadNote();
    setupMaximumSecurity();

    return cleanupSecurity;
  }, [id]);

  // Release pdf.js (render task, loading task, document) and any pending retry on unmount.
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      clearTimeout(retryTimerRef.current);
      releasePdf();
    };
  }, []);

  const releasePdf = () => {
    renderSeqRef.current += 1;
    try {
      renderTaskRef.current?.cancel();
    } catch (e) {
      // already finished
    }
    renderTaskRef.current = null;
    try {
      loadingTaskRef.current?.destroy();
    } catch (e) {
      // already destroyed
    }
    try {
      pdfDocRef.current?.destroy();
    } catch (e) {
      // already destroyed
    }
    loadingTaskRef.current = null;
    pdfDocRef.current = null;
    try {
      rangeLoaderRef.current?.destroy();
    } catch (e) {
      // already destroyed
    }
    rangeLoaderRef.current = null;
  };

  // Re-render sharply after browser zoom or a move between screens changes devicePixelRatio.
  useEffect(() => {
    let timer: any;
    const onResize = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        setDpr(window.devicePixelRatio || 1);
        // Phones: keep the page fitted to the width after a rotation, unless the reader zoomed by hand.
        if (window.innerWidth < 640 && !userZoomedRef.current) fitRef.current();
      }, 200);
    };
    window.addEventListener('resize', onResize);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  // The canvas draws the page; this effect draws it again whenever page, zoom, rotation or pixel ratio change.
  useEffect(() => {
    if (!continuous && totalPages > 0 && !error) renderPage(currentPage);
  }, [totalPages, currentPage, scale, rotation, dpr, loading, error]);

  // Phones open fitted to the width of the screen (the reader can still zoom).
  useEffect(() => {
    if (totalPages > 0 && !error && !loading && window.innerWidth < 640 && !userZoomedRef.current) fitRef.current();
  }, [totalPages, error, loading]);

  // iPhone safe areas: let the viewer reach the screen edges; the toolbar and status bar pad with env(safe-area-inset-*).
  useEffect(() => {
    const meta = document.querySelector('meta[name="viewport"]');
    const previous = meta?.getAttribute('content');
    if (meta && previous && !previous.includes('viewport-fit')) meta.setAttribute('content', `${previous}, viewport-fit=cover`);
    return () => {
      if (meta && previous != null) meta.setAttribute('content', previous);
    };
  }, []);

  // Screen time: counts only visible, active time and reports it in small beats.
  useEffect(() => {
    if (totalPages === 0 || error || !id) return;
    const tracker = createScreenTimeTracker({ send: (seconds) => sendHeartbeat(id, seconds) });
    tracker.start();
    return () => tracker.stop();
  }, [totalPages, error, id]);

  // Tamper check: the second watermark and the canvas must stay in the page and visible.
  useEffect(() => {
    if (totalPages === 0 || error) return;
    // Continuous mode: the scroll-area overlay, every page wrapper, each page's own watermark layer and the
    // canvas of every live page must be present and visible.
    const layerVisible = (el: Element, ref: DOMRect) => {
      if (!el.isConnected) return false;
      const style = window.getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return (
        style.display !== 'none' &&
        style.visibility === 'visible' &&
        parseFloat(style.opacity || '1') >= 0.9 &&
        r.width >= ref.width * 0.9 &&
        r.height >= ref.height * 0.9
      );
    };
    const checkContinuous = () => {
      const scroller = containerRef.current;
      const area = scroller?.parentElement;
      let ok = Boolean(scroller && area && scroller.isConnected && area.isConnected);
      if (ok && scroller && area) {
        const overlay = Array.from(area.children).find((c) => c.getAttribute('data-viewer-watermark') === 'overlay');
        ok = Boolean(overlay) && layerVisible(overlay as Element, scroller.getBoundingClientRect());
        if (ok) {
          const pages = scroller.querySelectorAll('[data-page]');
          ok = pages.length === totalPages;
          for (let i = 0; ok && i < pages.length; i += 1) {
            const wrapper = pages[i] as HTMLElement;
            const wrapperStyle = window.getComputedStyle(wrapper);
            const wrapperRect = wrapper.getBoundingClientRect();
            const mark = Array.from(wrapper.children).find((c) => c.getAttribute('data-viewer-watermark') === 'page');
            ok =
              wrapperStyle.display !== 'none' &&
              wrapperStyle.visibility === 'visible' &&
              Boolean(mark) &&
              layerVisible(mark as Element, wrapperRect);
            if (ok && wrapper.getAttribute('data-live') === 'true') {
              const canvas = wrapper.querySelector('canvas');
              ok = Boolean(canvas && canvas.isConnected);
            }
          }
        }
      }
      if (!ok) {
        releasePdf();
        document.querySelectorAll('canvas').forEach((c) => {
          c.getContext('2d')?.clearRect(0, 0, c.width, c.height);
          c.width = 0;
          c.height = 0;
        });
        setError(TAMPER_MESSAGE);
      }
    };
    let lastRun = 0;
    let pendingRun: any = null;
    // Canvas resizing while scrolling mutates the DOM constantly; run the observer's check at most every 250 ms.
    const throttled = () => {
      const wait = 250 - (Date.now() - lastRun);
      if (wait <= 0) {
        lastRun = Date.now();
        check();
      } else if (pendingRun === null) {
        pendingRun = setTimeout(() => {
          pendingRun = null;
          lastRun = Date.now();
          check();
        }, wait);
      }
    };
    const check = () => {
      if (!renderedRef.current || printingRef.current) return;
      if (continuous) {
        checkContinuous();
        return;
      }
      const overlay = overlayRef.current;
      const canvas = canvasRef.current;
      let ok = Boolean(overlay && canvas && overlay.isConnected && canvas.isConnected);
      if (ok && overlay && canvas) {
        const style = window.getComputedStyle(overlay);
        const o = overlay.getBoundingClientRect();
        const c = canvas.getBoundingClientRect();
        ok =
          style.display !== 'none' &&
          style.visibility === 'visible' &&
          parseFloat(style.opacity || '1') >= 0.9 &&
          o.width >= c.width * 0.9 &&
          o.height >= c.height * 0.9;
      }
      if (!ok) {
        releasePdf();
        const canvasEl = canvasRef.current;
        if (canvasEl) {
          canvasEl.getContext('2d')?.clearRect(0, 0, canvasEl.width, canvasEl.height);
        }
        setError(TAMPER_MESSAGE);
      }
    };
    const interval = setInterval(check, 1000);
    const observer = new MutationObserver(continuous ? throttled : check);
    if (continuous) {
      const area = containerRef.current?.parentElement;
      if (area) {
        observer.observe(area, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['style', 'class', 'hidden', 'data-viewer-watermark', 'data-page', 'data-live']
        });
      }
    } else if (containerRef.current) {
      observer.observe(containerRef.current, { childList: true, subtree: true, attributes: true });
    }
    return () => {
      clearInterval(interval);
      clearTimeout(pendingRun);
      observer.disconnect();
    };
  }, [totalPages, error]);

  const setupMaximumSecurity = () => {
    const blockAll = (e: any) => {
      const key = e.key?.toLowerCase();
      const isF12 = e.key === 'F12';
      const isDevTools = e.ctrlKey && e.shiftKey && (key === 'i' || key === 'j' || key === 'c');
      const mod = e.ctrlKey || e.metaKey;
      const isMacDevTools = e.metaKey && e.altKey && (key === 'i' || key === 'j' || key === 'c');
      const isViewSource = mod && key === 'u';
      const isSave = mod && key === 's';
      const isPrint = mod && key === 'p';

      if (isF12 || isDevTools || isMacDevTools || isViewSource || isSave || isPrint) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        
        
        return false;
      }
    };

    const blockRightClick = (e: any) => {
      e.preventDefault();
      e.stopPropagation();
      return false;
    };

    document.addEventListener('keydown', blockAll, true);
    document.addEventListener('keyup', blockAll, true);
    window.addEventListener('keydown', blockAll, true);
    window.addEventListener('keyup', blockAll, true);
    document.addEventListener('contextmenu', blockRightClick, true);
    window.addEventListener('contextmenu', blockRightClick, true);
    
    // Drag and selection start are blocked (the viewer is already non-selectable); form fields are exempt.
    const blockDrag = (e: any) => {
      e.preventDefault();
    };
    const blockSelect = (e: any) => {
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      e.preventDefault();
    };
    document.addEventListener('dragstart', blockDrag, true);
    document.addEventListener('selectstart', blockSelect, true);

    // Printing (including "Save as PDF") gives a blank page while the viewer is open.
    const printStyle = document.createElement('style');
    printStyle.id = 'sw-viewer-print';
    printStyle.textContent = '@media print { html, body { display: none !important; } }';
    document.head.appendChild(printStyle);
    const beforePrint = () => {
      printingRef.current = true;
      if (continuous) document.querySelectorAll('canvas').forEach((c) => ((c as HTMLCanvasElement).style.visibility = 'hidden'));
      else if (canvasRef.current) canvasRef.current.style.visibility = 'hidden';
    };
    const afterPrint = () => {
      printingRef.current = false;
      if (continuous) document.querySelectorAll('canvas').forEach((c) => ((c as HTMLCanvasElement).style.visibility = ''));
      else if (canvasRef.current) canvasRef.current.style.visibility = '';
    };
    window.addEventListener('beforeprint', beforePrint);
    window.addEventListener('afterprint', afterPrint);

    // Remember the body selection styles so leaving the viewer restores them for the rest of the app.
    const prevUserSelect = document.body.style.userSelect;
    const prevWebkitUserSelect = document.body.style.webkitUserSelect;
    document.body.style.userSelect = 'none';
    document.body.style.webkitUserSelect = 'none';

    (window as any).__cleanup = () => {
      document.removeEventListener('dragstart', blockDrag, true);
      document.removeEventListener('selectstart', blockSelect, true);
      window.removeEventListener('beforeprint', beforePrint);
      window.removeEventListener('afterprint', afterPrint);
      printStyle.remove();
      document.body.style.userSelect = prevUserSelect;
      document.body.style.webkitUserSelect = prevWebkitUserSelect;
      document.removeEventListener('keydown', blockAll, true);
      document.removeEventListener('keyup', blockAll, true);
      window.removeEventListener('keydown', blockAll, true);
      window.removeEventListener('keyup', blockAll, true);
      document.removeEventListener('contextmenu', blockRightClick, true);
      window.removeEventListener('contextmenu', blockRightClick, true);
    };
  };

  const cleanupSecurity = () => {
    if ((window as any).__cleanup) (window as any).__cleanup();
  };

  const loadNote = async () => {
    if (!id || !user || !token) {
      rememberCurrentPage();
      navigate('/auth');
      return;
    }

    try {
      const noteData = await getNote(id);
      if (!noteData) {
        setLoading(false);
        return;
      }
      setNote(noteData);

      const bundles = await getBundles();
      const bundle = bundles.find((b: any) =>
        b.noteIds && Array.isArray(b.noteIds) && b.noteIds.some((n: any) => n._id === id || n === id)
      );
      setRelatedBundle(bundle);

      if (noteData.price === 0) {
        setHasAccess(true);
        setHasAccess(true);
      } else {
let access = await checkAccess('note', id);
        if (!access && bundle?._id) {
          const bundleAccess = await checkAccess('bundle', bundle._id);
          access = bundleAccess;
        }        setHasAccess(access);
      }
    } catch (error) {
      console.error('Load note error:', error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (hasAccess && id) {
      retriesRef.current = 0;
      loadPDF();
    }
  }, [hasAccess, id]);

  // pdf.js comes from the static tag in index.html; wait for it (bounded), never inject another.
  const waitForPdfJs = async () => {
    for (let i = 0; i < 50; i++) {
      if ((window as any).pdfjsLib) return (window as any).pdfjsLib;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('PDF library failed to load');
  };

  const loadPDF = async () => {
    setError('');
    releasePdf();
    renderedRef.current = false;
    try {
      const pdfjsLib = await waitForPdfJs();
      if (unmountedRef.current) return;
      pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
      // A fresh 60 s viewer token for every attempt.
      const url = await getNotePDFUrl(id as string);
      if (unmountedRef.current) return;
      setPdfUrl(url);
      setSessionId(sessionIdFromUrl(url));
      setLoadProgress(null);
      let docParams: any = null;
      if (typeof pdfjsLib.PDFDataRangeTransport === 'function') {
        try {
          const loader = await createRangeLoader(pdfjsLib, {
            firstUrl: url,
            refreshUrl: () => getNotePDFUrl(id as string),
            onStage: (percent) => {
              if (!unmountedRef.current) setLoadProgress(percent);
            },
            onFatal: (e: any) => {
              if (unmountedRef.current) return;
              if (e?.status === 401) setError('Your session expired. Please sign in again.');
              else if (e?.status === 429) setError('Too many documents opened. Please try again later.');
              else setError('Could not load this PDF. Please try again later.');
            }
          });
          if (unmountedRef.current) {
            loader.destroy();
            return;
          }
          rangeLoaderRef.current = loader;
          docParams = loader.params;
        } catch (e: any) {
          if (e?.name !== 'RangeUnsupportedError') throw e;
          // Server without byte ranges: load the plain URL as before.
        }
      }
      const task = pdfjsLib.getDocument(docParams || { url, isEvalSupported: false });
      if (!docParams) {
        task.onProgress = (p: { loaded: number; total?: number }) => {
          if (unmountedRef.current || !p || !p.total) return;
          setLoadProgress(Math.min(99, Math.floor((p.loaded / p.total) * 100)));
        };
      }
      loadingTaskRef.current = task;
      const pdf = await task.promise;
      if (unmountedRef.current) {
        task.destroy();
        return;
      }
      pdfDocRef.current = pdf;
      setDocVersion((v) => v + 1);
      setCurrentPage(1);
      setTotalPages(pdf.numPages);
    } catch (err: any) {
      if (unmountedRef.current) return;
      const status = err?.response?.status ?? err?.status;
      if (status === 401 || err?.name === 'UnexpectedResponseException' && err?.status === 401) {
        setError('Your session expired. Please sign in again.');
        return;
      }
      if (status === 429) {
        setError('Too many documents opened. Please try again later.');
        return;
      }
      if (retriesRef.current < 3) {
        retriesRef.current += 1;
        retryTimerRef.current = setTimeout(loadPDF, 1000 * retriesRef.current);
        return;
      }
      setError('Could not load this PDF. Please try again later.');
    }
  };

  const renderPage = async (pageNum: number) => {
    if (!pdfDocRef.current || !canvasRef.current) return;

    // The newest request wins: cancel any ongoing render and ignore stale results.
    const seq = ++renderSeqRef.current;
    if (renderTaskRef.current) {
      renderTaskRef.current.cancel();
      renderTaskRef.current = null;
    }

    setRendering(true);

    try {
      const page = await pdfDocRef.current.getPage(pageNum);
      if (seq !== renderSeqRef.current || !canvasRef.current) return;
      const canvas = canvasRef.current;
      const context = canvas.getContext('2d');
      if (!context) return;

      // CSS size is unchanged (zoom x page size); the canvas bitmap is that size times the pixel ratio.
      const cssViewport = page.getViewport({ scale, rotation });
      const geo = computeRenderGeometry({
        cssWidth: cssViewport.width,
        cssHeight: cssViewport.height,
        dpr: window.devicePixelRatio || 1
      });
      const viewport = page.getViewport({ scale: scale * geo.outputScale, rotation });

      canvas.width = geo.canvasWidth;
      canvas.height = geo.canvasHeight;
      canvas.style.width = `${cssViewport.width}px`;

      context.clearRect(0, 0, canvas.width, canvas.height);

      const renderContext = {
        canvasContext: context,
        viewport: viewport
      };
      
      const task = page.render(renderContext);
      renderTaskRef.current = task;
      await task.promise;
      if (seq !== renderSeqRef.current) return;
      renderTaskRef.current = null;
      
      // Draw watermark (same look in CSS pixels; the transform maps it onto the sharper bitmap)
      drawCanvasWatermark(context, {
        outputScale: geo.outputScale,
        cssWidth: cssViewport.width,
        cssHeight: cssViewport.height,
        email: String(user?.email)
      });
      renderedRef.current = true;
      if (typeof page.cleanup === 'function') page.cleanup();
    } catch (error: any) {
      if (error.name !== 'RenderingCancelledException') {
        console.error('Render error:', error);
      }
    } finally {
      if (seq === renderSeqRef.current) setRendering(false);
    }
  };

  const changePage = (newPage: number) => {
    if (newPage >= 1 && newPage <= totalPages && newPage !== currentPage) {
      setCurrentPage(newPage);
    }
  };

  // Previous and Next in continuous mode move one page from where the reader is heading (the pending target while a smooth scroll runs).
  const stepPage = (delta: number) => {
    if (!continuous) {
      changePage(currentPage + delta);
      return;
    }
    const from = pagesRef.current?.getTargetPage() ?? currentPage;
    const next = from + delta;
    if (next >= 1 && next <= totalPages) pagesRef.current?.scrollToPage(next, { smooth: true });
  };

  const changeScale = (newScale: number) => {
    const clampedScale = Math.max(0.5, Math.min(3.0, newScale));
    setScale(clampedScale);
  };

  const changeRotation = (newRotation: number) => {
    setRotation(newRotation % 360);
  };
  const fitToWidth = () => {
    if (containerRef.current && pdfDocRef.current) {
      // clientWidth already excludes any scrollbar, so hiding it needs no change here. Container padding is 16 px per side on phones (p-2) and 32 px from sm up (p-4), plus a little slack.
      const containerWidth = containerRef.current.clientWidth - (window.innerWidth < 640 ? 18 : 40);
      pdfDocRef.current.getPage(currentPage).then((page: any) => {
        const viewport = page.getViewport({ scale: 1, rotation });
        const newScale = containerWidth / viewport.width;
        changeScale(newScale);
      });
    }
  };

  fitRef.current = fitToWidth;

  if (loading) {
    return (
      <div className="min-h-app bg-[#323639] flex items-center justify-center px-4">
        <div className="text-white text-xl">Loading PDF...</div>
      </div>
    );
  }

  if (!hasAccess) {
    return (
      <div className="min-h-app bg-[#323639] flex items-center justify-center px-4">
        <div className="text-center text-white">
          <div className="text-6xl mb-4">🔒</div>
          <h1 className="text-2xl font-bold mb-4">Access Denied</h1>
          <button onClick={() => navigate('/notes')} className="bg-[#5f6368] hover:bg-[#6e7175] text-white px-6 py-3 rounded">
            Back to Notes
          </button>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-app bg-[#323639] flex items-center justify-center px-4">
        <div className="text-center text-white">
          <h1 className="text-2xl font-bold mb-4">{error}</h1>
          <button onClick={() => navigate('/notes')} className="bg-[#5f6368] hover:bg-[#6e7175] text-white px-6 py-3 rounded">
            Back to Notes
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="h-app w-full max-w-full overflow-hidden bg-[#323639] flex flex-col" style={{ userSelect: 'none' }}>
      {/* Chrome-Style Toolbar. Two rows on phones (title and tools, then pages and zoom), one row from 640 px. */}
      <div className="bg-[#323639] shadow-lg flex-shrink-0 pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1 px-2 py-1 sm:flex sm:justify-between sm:px-4 sm:py-2">
          {/* Left Section */}
          <div className="col-start-1 row-start-1 flex min-w-0 items-center space-x-1 sm:space-x-2">
            <button 
              onClick={() => { window.close(); navigate('/notes'); }}
              className="w-9 h-9 sm:w-10 sm:h-10 flex-shrink-0 flex items-center justify-center text-[#e8eaed] hover:bg-[#5f6368] rounded-full transition"
              title="Close"
            >
              <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/>
              </svg>
            </button>
            <div className="h-8 w-px flex-shrink-0 bg-[#5f6368]"></div>
            <div className="min-w-0 text-[#e8eaed] text-sm font-medium truncate sm:max-w-[200px]">
              {note?.title}
            </div>
          </div>

          {/* Center Section - Page Navigation */}
          <div className="col-start-1 row-start-2 flex items-center space-x-1 sm:space-x-2">
            <button 
              onClick={() => stepPage(-1)}
              disabled={totalPages === 0 || currentPage === 1}
              className="w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center text-[#e8eaed] hover:bg-[#5f6368] rounded-full transition disabled:opacity-30 disabled:cursor-not-allowed"
              title="Previous page"
            >
              <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M15.41 7.41L14 6l-6 6 6 6 1.41-1.41L10.83 12z"/>
              </svg>
            </button>
            
            <div className="flex items-center space-x-1 text-[#e8eaed] text-sm">
              <input 
                type="number" 
                value={totalPages === 0 ? '' : continuous ? pageDraft ?? currentPage : currentPage}
                disabled={totalPages === 0}
                onChange={(e) => {
                  const page = parseInt(e.target.value);
                  if (continuous) {
                    setPageDraft(e.target.value);
                    if (!isNaN(page) && page >= 1 && page <= totalPages) pagesRef.current?.scrollToPage(page);
                    return;
                  }
                  if (!isNaN(page)) changePage(page);
                }}
                onBlur={() => setPageDraft(null)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') setPageDraft(null);
                }}
                className="w-11 sm:w-12 bg-[#5f6368] text-center rounded px-1 py-1 outline-none"
                min="1"
                max={totalPages > 0 ? totalPages : undefined}
              />
              {totalPages > 0 && (
                <>
                  <span>/</span>
                  <span>{totalPages}</span>
                </>
              )}
            </div>
            
            <button 
              onClick={() => stepPage(1)}
              disabled={totalPages === 0 || currentPage === totalPages}
              className="w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center text-[#e8eaed] hover:bg-[#5f6368] rounded-full transition disabled:opacity-30 disabled:cursor-not-allowed"
              title="Next page"
            >
              <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z"/>
              </svg>
            </button>
          </div>

          {/* Right Section - Zoom & Tools (separate grid cells on phones) */}
          <div className="contents sm:flex sm:items-center sm:space-x-1">
            <div className="col-start-2 row-start-2 flex items-center space-x-0.5 sm:space-x-1">
            <button 
              onClick={() => { userZoomedRef.current = true; changeScale(scale - 0.25); }}
              className="w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center text-[#e8eaed] hover:bg-[#5f6368] rounded-full transition"
              title="Zoom out"
            >
              <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/>
                <path d="M7 9h5v1H7z"/>
              </svg>
            </button>
            
            <div className="px-1.5 sm:px-2 py-1 bg-[#5f6368] text-[#e8eaed] text-sm rounded min-w-[46px] sm:min-w-[60px] text-center">
              {Math.round(scale * 100)}%
            </div>
            
            <button 
              onClick={() => { userZoomedRef.current = true; changeScale(scale + 0.25); }}
              className="w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center text-[#e8eaed] hover:bg-[#5f6368] rounded-full transition"
              title="Zoom in"
            >
              <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/>
                <path d="M12 10h-2v2H9v-2H7V9h2V7h1v2h2z"/>
              </svg>
            </button>

            </div>
            <div className="h-8 w-px bg-[#5f6368] mx-1 hidden sm:block"></div>
            <div className="col-start-2 row-start-1 flex items-center space-x-0.5 sm:space-x-1">
            <button 
              onClick={() => { userZoomedRef.current = false; fitToWidth(); }}
              className="w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center text-[#e8eaed] hover:bg-[#5f6368] rounded-full transition"
              title="Fit to width"
            >
              <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/>
              </svg>
            </button>

            <button 
              onClick={() => changeRotation(rotation + 90)}
              className="w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center text-[#e8eaed] hover:bg-[#5f6368] rounded-full transition"
              title="Rotate clockwise"
            >
              <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M15.55 5.55L11 1v3.07C7.06 4.56 4 7.92 4 12s3.05 7.44 7 7.93v-2.02c-2.84-.48-5-2.94-5-5.91s2.16-5.43 5-5.91V10l4.55-4.45zM19.93 11c-.17-1.39-.72-2.73-1.62-3.89l-1.42 1.42c.54.75.88 1.6 1.02 2.47h2.02zM13 17.9v2.02c1.39-.17 2.74-.71 3.9-1.61l-1.44-1.44c-.75.54-1.59.89-2.46 1.03zm3.89-2.42l1.42 1.41c.9-1.16 1.45-2.5 1.62-3.89h-2.02c-.14.87-.48 1.72-1.02 2.48z"/>
              </svg>
            </button>
            </div>
          </div>
        </div>
      </div>

      {/* PDF pages: one scrolling column in continuous mode, one canvas when the rollback switch is off. */}
      {continuous ? (
        totalPages > 0 && pdfDocRef.current ? (
          <ContinuousPages
            key={docVersion}
            ref={pagesRef}
            pdfDoc={pdfDocRef.current}
            numPages={totalPages}
            scale={scale}
            rotation={rotation}
            dpr={dpr}
            email={String(user?.email || '')}
            sessionId={sessionId}
            scrollerRef={containerRef}
            onCurrentPage={setCurrentPage}
            onPageRendered={() => {
              renderedRef.current = true;
            }}
          />
        ) : (
          <div className="flex-1 min-h-0 min-w-0 bg-[#525659] flex flex-col items-center justify-center px-6">
            {totalPages === 0 && !error && (
              <div role="status" className="w-full max-w-xs text-center text-[#e8eaed] text-sm">
                <div>{`Loading document...${loadProgress !== null ? ` ${loadProgress}%` : ''}`}</div>
                <div className="mt-3 h-1 w-full rounded bg-[#323639] overflow-hidden">
                  <div
                    className="h-full bg-[#8ab4f8] transition-all"
                    style={{ width: `${loadProgress === null ? 0 : loadProgress}%` }}
                  />
                </div>
              </div>
            )}
          </div>
        )
      ) : (
      <div 
        ref={containerRef}
        className="viewer-scroller flex-1 min-h-0 min-w-0 overflow-auto overscroll-contain bg-[#525659] flex items-start justify-center p-2 sm:p-4"
      >
        <div className="relative max-w-full min-w-0" style={{ lineHeight: 0 }}>
          <canvas 
            ref={canvasRef} 
            className="shadow-2xl bg-white max-w-full h-auto"
            style={{ 
              userSelect: 'none'
            }}
            draggable={false}
            onContextMenu={(e) => e.preventDefault()}
          />
          <ViewerWatermark ref={overlayRef} email={user?.email || ''} sessionId={sessionId} />
        </div>
      </div>

      )}

      {/* Status Bar: not rendered on phones, where the height goes to the scroll area. */}
      {!phone && (
      <div className="bg-[#323639] border-t border-[#5f6368] flex-shrink-0 px-3 sm:px-4 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-xs text-[#9aa0a6]">
        <div className="flex min-w-0 max-w-full items-center space-x-2 sm:space-x-3">
          <span className="flex flex-shrink-0 items-center">
            <svg className="w-4 h-4 mr-1" fill="currentColor" viewBox="0 0 24 24">
              <path d="M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4zm0 10.99h7c-.53 4.12-3.28 7.79-7 8.94V12H5V6.3l7-3.11v8.8z"/>
            </svg>
            Secure View
          </span>
          <span>•</span>
          <span className="min-w-0 truncate">{user?.email}</span>
        </div>
        <span className="flex-shrink-0">© SelfWinner {new Date().getFullYear()}</span>
      </div>
      )}
    </div>
  );
};

export default SecurePDFViewer;