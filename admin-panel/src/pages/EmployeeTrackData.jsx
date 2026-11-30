import { AnimatePresence, motion } from 'framer-motion';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  ArrowUpDown,
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  FileText,
  Loader2,
  Map as MapIcon,
  MapPin,
  Search,
  TrendingUp
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import api from '../api/axios';
import CalendarPicker from '../components/CalendarPicker';

import socket, { subscribeTracking } from '../socket';

const EmployeeTrackData = () => {

  const { userId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const date = searchParams.get('date') || new Date().toISOString().split('T')[0];

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [showCalendar, setShowCalendar] = useState(false);
  const [showExportOptions, setShowExportOptions] = useState(false);
  const calendarRef = useRef(null);
  const exportRef = useRef(null);

  // Pagination and Logs state
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 10;
  const [logs, setLogs] = useState([]);
  const [totalLogsCount, setTotalLogsCount] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [logsLoading, setLogsLoading] = useState(false);
  const [resolvedAddresses, setResolvedAddresses] = useState({});
  const [sortOrder, setSortOrder] = useState('asc'); // 'asc' = Earliest First (Morning -> Evening), 'desc' = Latest First

  // Debounce search term to prevent rapid DB queries while typing
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchTerm);
      setCurrentPage(1);
    }, 350);
    return () => clearTimeout(timer);
  }, [searchTerm]);

  const formatLogAddress = (log) => {
    if (!log) return 'Recorded Location';
    const numLat = Number(log.latitude);
    const numLng = Number(log.longitude);
    const key = (!isNaN(numLat) && !isNaN(numLng)) ? `${numLat.toFixed(3)},${numLng.toFixed(3)}` : null;

    if (key && resolvedAddresses[key]) {
      return resolvedAddresses[key];
    }

    if (log.address &&
        log.address !== 'Address not resolved' &&
        log.address !== 'Live Tracking...' &&
        log.address !== 'Address not found' &&
        log.address !== 'Location unknown' &&
        !String(log.address).startsWith('Location near')) {
      return log.address;
    }

    return (key && resolvedAddresses[key]) ? resolvedAddresses[key] : (log.address && !String(log.address).startsWith('Location near') ? log.address : 'Location recorded');
  };

  // Client-side reverse geocoding fallback for any logs that have missing or 'Location near...' addresses
  // Uses sequential, rate-limited processing to adhere to Nominatim 1 req/sec policy
  useEffect(() => {
    if (!logs || logs.length === 0) return;

    const needed = [];
    logs.forEach(log => {
      const isInvalid = !log.address ||
        log.address === 'Address not resolved' ||
        log.address === 'Live Tracking...' ||
        log.address === 'Address not found' ||
        log.address === 'Location unknown' ||
        String(log.address).startsWith('Location near');

      const numLat = Number(log.latitude);
      const numLng = Number(log.longitude);
      if (isInvalid && !isNaN(numLat) && !isNaN(numLng)) {
        const key = `${numLat.toFixed(3)},${numLng.toFixed(3)}`;
        if (!resolvedAddresses[key] && !needed.some(item => item.key === key)) {
          needed.push({ key, lat: numLat, lng: numLng });
        }
      }
    });

    if (needed.length === 0) return;

    let isCancelled = false;
    const processQueue = async () => {
      const itemsToResolve = needed.slice(0, 10);
      for (const { key, lat, lng } of itemsToResolve) {
        if (isCancelled) break;
        try {
          const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}`, {
            headers: { 'Accept-Language': 'en' }
          }).then(r => r.json());
          if (!isCancelled && res?.display_name) {
            setResolvedAddresses(prev => ({ ...prev, [key]: res.display_name }));
          }
        } catch (_) {}
        await new Promise(r => setTimeout(r, 1000));
      }
    };

    processQueue();
    return () => {
      isCancelled = true;
    };
  }, [logs]);

  // Fetch summary once date/userId changes
  useEffect(() => {
    fetchSummaryDetails();
  }, [userId, date]);

  // Fetch logs whenever date, userId, page, sortOrder, or debounced search term changes
  useEffect(() => {
    fetchLogs();
  }, [userId, date, currentPage, debouncedSearch, sortOrder]);

  // Real-time updates (opt-in room, only while viewing today)
  useEffect(() => {
    const isToday = date === new Date().toISOString().split('T')[0];
    if (!isToday || !userId) return undefined;

    // Refresh the table at most once per 30s instead of on every GPS batch
    let refreshTimer = null;
    const scheduleRefresh = () => {
      if (refreshTimer) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        fetchLogs();
      }, 30000);
    };

    const handleLiveUpdate = (payload) => {
      if (String(payload?.userId) !== String(userId)) return;
      const incoming = payload.totalDistance ?? payload.distance;
      const batchDelta = Number(payload.batchDistanceKm) || 0;
      if (incoming !== undefined || batchDelta > 0) {
        setData(prev => {
          if (!prev) return prev;
          const prevDist = payload.isCrossDayTransition ? 0 : (Number(prev.summary?.totalDistance) || 0);
          const incomingNum = incoming !== undefined && incoming !== null ? Number(incoming) : 0;
          const nextDist = parseFloat(Math.max(prevDist + batchDelta, incomingNum).toFixed(2));
          return { ...prev, summary: { ...prev.summary, totalDistance: nextDist } };
        });
      }
      if ((Array.isArray(payload.path) && payload.path.length > 0) || payload.time) scheduleRefresh();
    };

    socket.on('liveTrackingUpdate', handleLiveUpdate);
    socket.on('locationUpdated', handleLiveUpdate);
    const unsubscribe = subscribeTracking('user', userId);
    return () => {
      unsubscribe();
      if (refreshTimer) clearTimeout(refreshTimer);
      socket.off('liveTrackingUpdate', handleLiveUpdate);
      socket.off('locationUpdated', handleLiveUpdate);
    };
  }, [userId, date, currentPage, debouncedSearch, sortOrder]);

  const fetchSummaryDetails = async () => {
    try {
      setLoading(true);
      const res = await api.get(`/reports/track-details/${userId}?date=${date}&excludeLogs=true&summaryOnly=true`);
      setData(res.data.data);
      setCurrentPage(1);
    } catch (err) {
      toast.error('Failed to load track data');
    } finally {
      setLoading(false);
    }
  };

  const fetchLogs = async () => {
    try {
      setLogsLoading(true);
      const res = await api.get(`/reports/track-details/${userId}?date=${date}&onlyLogs=true&page=${currentPage}&limit=${itemsPerPage}&search=${debouncedSearch}&sortOrder=${sortOrder}`);
      if (res.data.success && res.data.data) {
        setLogs(res.data.data.logs || []);
        setTotalLogsCount(res.data.data.pagination?.total || 0);
        setTotalPages(res.data.data.pagination?.pages || 1);
      }
    } catch (err) {
      console.error('Failed to load logs:', err);
    } finally {
      setLogsLoading(false);
    }
  };

  const currentLogs = logs;
  const totalCount = totalLogsCount;
  const indexOfFirstItem = (currentPage - 1) * itemsPerPage;
  const indexOfLastItem = currentPage * itemsPerPage;

  const handleExportCSV = async () => {
    try {
      toast.loading('Preparing CSV export...', { id: 'export-csv' });
      // Fetch logs matching search filters with a safe limit
      const res = await api.get(`/reports/track-details/${userId}?date=${date}&onlyLogs=true&page=1&limit=10000&search=${debouncedSearch}&sortOrder=${sortOrder}`);
      const exportLogs = res.data?.data?.logs || [];
      if (!exportLogs.length) {
        toast.error('No data to download', { id: 'export-csv' });
        return;
      }

      const headers = ["Date", "Time", "Address", "Latitude", "Longitude", "Distance (m)", "Status"];
      const rows = exportLogs.map(log => [
        new Date(log.time).toLocaleDateString('en-GB'),
        new Date(log.time).toLocaleTimeString([], { hour12: true }),
        `"${(log.address && !String(log.address).startsWith('Location near') ? log.address : formatLogAddress(log)).replace(/"/g, '""')}"`,
        log.latitude,
        log.longitude,
        log.distanceFromPrevious || 0,
        log.isSuspicious ? 'GLITCH' : 'VALID'
      ]);

      const csvContent = "data:text/csv;charset=utf-8,"
        + [headers.join(","), ...rows.map(e => e.join(","))].join("\n");

      const encodedUri = encodeURI(csvContent);
      const link = document.createElement("a");
      link.setAttribute("href", encodedUri);
      const employeeName = (data?.employee?.name || 'Employee').replace(/[^a-zA-Z0-9_-]/g, '_');
      link.setAttribute("download", `TrackLogs_${employeeName}_${date}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      toast.success('CSV exported successfully', { id: 'export-csv' });
    } catch (err) {
      toast.error('Export failed', { id: 'export-csv' });
    }
  };

  const handleExportPDF = async () => {
    try {
      toast.loading('Preparing PDF export...', { id: 'export-pdf' });
      // Fetch logs matching search filters with a safe limit
      const res = await api.get(`/reports/track-details/${userId}?date=${date}&onlyLogs=true&page=1&limit=10000&search=${debouncedSearch}&sortOrder=${sortOrder}`);
      const exportLogs = res.data?.data?.logs || [];
      if (!exportLogs.length) {
        toast.error('No data to download', { id: 'export-pdf' });
        return;
      }

      const doc = new jsPDF();
      doc.setFontSize(20);
      doc.setTextColor(79, 70, 229);
      doc.text('Employee Track Logs', 14, 22);

      const employeeName = data?.employee?.name || 'Employee';
      const department = data?.employee?.department || 'General';
      const totalDistance = (data?.summary?.totalDistance || 0).toFixed(2);

      doc.setFontSize(10);
      doc.setTextColor(100, 116, 139);
      doc.text(`Employee: ${employeeName}`, 14, 30);
      doc.text(`Department: ${department}`, 14, 35);
      doc.text(`Date: ${date}`, 14, 40);
      doc.text(`Total Distance: ${totalDistance} KM`, 14, 45);

      const headers = [["Time", "Address", "Coordinates", "Distance", "Status"]];
      const body = exportLogs.map(log => [
        new Date(log.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true }),
        (log.address && !String(log.address).startsWith('Location near') ? log.address : formatLogAddress(log)),
        `${log.latitude.toFixed(6)}, ${log.longitude.toFixed(6)}`,
        log.isSuspicious ? 'GLITCH' : `${(log.distanceFromPrevious || 0).toFixed(1)}m`,
        log.isSuspicious ? 'Suspicious' : 'Valid'
      ]);

      autoTable(doc, {
        head: headers,
        body: body,
        startY: 55,
        theme: 'grid',
        styles: { fontSize: 8 },
        headStyles: { fillColor: [79, 70, 229], textColor: [255, 255, 255], fontStyle: 'bold' },
        alternateRowStyles: { fillColor: [248, 250, 252] }
      });

      const safeFilename = employeeName.replace(/[^a-zA-Z0-9_-]/g, '_');
      doc.save(`TrackLogs_${safeFilename}_${date}.pdf`);
      toast.success('PDF exported successfully', { id: 'export-pdf' });
    } catch (err) {
      toast.error('Export failed', { id: 'export-pdf' });
    }
  };


  useEffect(() => {
    const handleClickOutside = (event) => {
      if (calendarRef.current && !calendarRef.current.contains(event.target)) {
        setShowCalendar(false);
      }
      if (exportRef.current && !exportRef.current.contains(event.target)) {
        setShowExportOptions(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center h-[60vh] gap-4">
        <Loader2 className="animate-spin text-indigo-600" size={40} />
        <p className="text-sm font-bold text-slate-400">Loading track logs...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-fade-up">
      {/* Premium Header Filters */}
      <div className="flex flex-col lg:flex-row justify-between items-center gap-6">
        <div className="flex items-center gap-4">
          <button
            onClick={() => navigate(`/tracking-dashboard?date=${date}`)}
            className="p-3 bg-white rounded-2xl border border-slate-100 shadow-sm text-slate-400 hover:text-indigo-600 transition-all hover:scale-105 active:scale-95"
          >
            <ChevronLeft size={20} />
          </button>
          <div>
            <h1 className="text-xl font-bold text-slate-800 tracking-tight">Track Logs</h1>
            <p className="text-[10px] font-bold text-slate-400 tracking-widest ">Detailed Activity Table</p>
          </div>
        </div>

        <div className="flex items-center gap-4">
          <div className="relative group min-w-[240px]">
            <Search size={16} className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400 group-focus-within:text-indigo-600 transition-colors" />
            <input
              type="text"
              placeholder="Search address..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full bg-white border border-slate-200 pl-12 pr-4 py-3 rounded-2xl text-[11px] font-bold text-slate-700 outline-none focus:border-indigo-100 transition-all shadow-sm"
            />
          </div>

          <div className="relative" ref={calendarRef}>
            <button
              onClick={() => setShowCalendar(!showCalendar)}
              className="flex items-center gap-3 bg-white border border-slate-200 px-6 py-3 rounded-2xl shadow-sm hover:bg-slate-50 transition-all"
            >
              <Calendar size={16} className="text-indigo-600" />
              <span className="text-xs font-bold text-slate-700">{new Date(date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}</span>
              <ChevronDown size={14} className={`text-slate-400 transition-transform ${showCalendar ? 'rotate-180' : ''}`} />
            </button>

            <AnimatePresence>
              {showCalendar && (
                <motion.div
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 10 }}
                  exit={{ opacity: 0, y: 10 }}
                  className="absolute top-full right-0 mt-3 z-50 bg-white border border-slate-100 rounded-3xl shadow-2xl p-4"
                >
                  <CalendarPicker
                    selectedDate={date}
                    onSelect={(newDate) => {
                      setSearchParams({ date: newDate });
                      setShowCalendar(false);
                    }}
                    onClose={() => setShowCalendar(false)}
                  />
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <div className="relative" ref={exportRef}>
            <button
              onClick={() => setShowExportOptions(!showExportOptions)}
              className="flex items-center gap-2 bg-indigo-600 text-white px-6 py-3 rounded-2xl text-xs font-bold hover:bg-indigo-700 hover:-translate-y-0.5 transition-all shadow-[0_10px_25px_rgba(79,70,229,0.25)] active:scale-95"
            >
              <Download size={16} />
              Export Data
              <ChevronDown size={14} className={`transition-transform ${showExportOptions ? 'rotate-180' : ''}`} />
            </button>

            <AnimatePresence>
              {showExportOptions && (
                <motion.div
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 10 }}
                  className="absolute right-0 mt-2 w-48 bg-white rounded-2xl shadow-2xl border border-slate-50 py-2 z-50 overflow-hidden"
                >
                  <button
                    onClick={() => { handleExportCSV(); setShowExportOptions(false); }}
                    className="w-full px-4 py-2.5 text-left text-[11px] font-bold text-slate-600 hover:bg-slate-50 hover:text-indigo-600 transition-colors flex items-center gap-2"
                  >
                    <Download size={14} className="text-slate-400" />
                    Export as CSV
                  </button>
                  <button
                    onClick={() => { handleExportPDF(); setShowExportOptions(false); }}
                    className="w-full px-4 py-2.5 text-left text-[11px] font-bold text-slate-600 hover:bg-slate-50 hover:text-rose-600 transition-colors flex items-center gap-2"
                  >
                    <FileText size={14} className="text-slate-400" />
                    Export as PDF
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>

      {/* Employee Summary Card */}
      <div className="bg-white p-8 rounded-[2.5rem] border border-slate-100 shadow-sm relative group overflow-hidden">
        <div className="absolute top-0 right-0 w-32 h-32 bg-indigo-50/50 rounded-bl-[5rem] -mr-8 -mt-8 transition-all group-hover:scale-110" />

        <div className="flex flex-col lg:flex-row items-center gap-8 relative">
          <div
            onClick={() => navigate(`/employee/${userId}`)}
            className="w-24 h-24 rounded-3xl bg-indigo-50 flex items-center justify-center text-indigo-600 border-4 border-white shadow-2xl overflow-hidden cursor-pointer hover:scale-105 transition-transform"
          >
            {data?.employee?.profileImage ? (
              <img src={data.employee.profileImage} alt="" className="w-full h-full object-cover" />
            ) : (
              <span className="text-3xl font-bold">{data?.employee?.name?.charAt(0)}</span>
            )}
          </div>

          <div className="flex-1 grid grid-cols-2 md:grid-cols-3 gap-y-6 gap-x-12">
            <div>
              <p className="text-[10px] font-bold text-slate-400 tracking-widest  mb-1">Employee</p>
              <p
                onClick={() => navigate(`/employee/${userId}`)}
                className="text-sm font-bold text-slate-900 hover:text-indigo-600 cursor-pointer transition-colors"
              >
                {data?.employee?.name}
              </p>
              <p className="text-[11px] font-bold text-slate-500 mt-0.5">{data?.employee?.designation}</p>
            </div>

            <div>
              <p className="text-[10px] font-bold text-slate-400 tracking-widest  mb-1">Department</p>
              <p className="text-sm font-bold text-slate-800">{data?.employee?.department}</p>
            </div>

            <div>
              <p className="text-[10px] font-bold text-slate-400 tracking-widest mb-1">Tracking Summary</p>
              <p className="text-sm font-bold text-indigo-600">{(data?.summary?.totalDistance || 0).toFixed(2)} KM</p>
              <p className="text-[10px] font-bold text-slate-400 mt-1">Total Distance Today</p>
            </div>

            <div className="flex items-center gap-3">
              <button
                onClick={() => navigate(`/track-route/${userId}?date=${date}`)}
                className="flex-1 px-6 py-3 bg-indigo-600 text-white rounded-2xl text-[11px] font-bold flex items-center justify-center gap-2 shadow-[0_8px_20px_rgba(79,70,229,0.25)] hover:bg-indigo-700 hover:-translate-y-0.5 transition-all active:scale-95"
              >
                <MapIcon size={14} /> View Map
              </button>
              <div className="flex-1 px-6 py-3 bg-slate-50 text-slate-400 rounded-2xl text-[11px] font-bold flex items-center justify-center gap-2 border border-slate-100">
                <FileText size={14} /> Table View
              </div>
            </div>
          </div>
        </div>
      </div>



      {/* Logs Table Section */}
      <div className="bg-white rounded-[2.5rem] border border-slate-100 shadow-xl overflow-hidden">
        <div className="p-8 border-b border-slate-50 flex flex-wrap justify-between items-center gap-4 bg-slate-50/30">
          <div className="flex items-center gap-3">
            <h3 className="text-sm font-bold text-slate-800 tracking-widest flex items-center gap-3 m-0">
              <TrendingUp size={18} className="text-indigo-600" />
              ACTIVITY LOGS
            </h3>
            <span className="text-[10px] font-bold text-indigo-600 bg-indigo-50 px-3 py-1 rounded-full border border-indigo-100">
              {totalCount} Records Found
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => {
                setSortOrder(prev => prev === 'asc' ? 'desc' : 'asc');
                setCurrentPage(1);
              }}
              className="px-3.5 py-1.5 rounded-xl border border-slate-200 bg-white text-slate-700 text-[11px] font-bold hover:bg-slate-50 hover:border-indigo-200 transition-all flex items-center gap-2 shadow-sm active:scale-95"
              title="Click to toggle sorting order between Earliest and Latest"
            >
              <ArrowUpDown size={13} className="text-indigo-600" />
              <span>{sortOrder === 'asc' ? 'Earliest First (Morning → Evening)' : 'Latest First (Evening → Morning)'}</span>
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr>
                <th className="px-8 py-5 text-[10px] font-bold text-slate-400 tracking-widest  border-b border-slate-50">Time</th>
                <th className="px-8 py-5 text-[10px] font-bold text-slate-400 tracking-widest  border-b border-slate-50">Location Address</th>
                <th className="px-8 py-5 text-[10px] font-bold text-slate-400 tracking-widest  border-b border-slate-50">Coordinates</th>
                <th className="px-8 py-5 text-[10px] font-bold text-slate-400 tracking-widest  border-b border-slate-50 text-center">Distance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {currentLogs.map((log, idx) => (
                <tr key={idx} className="hover:bg-slate-50/50 transition-colors group">
                  <td className="px-8 py-5">
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-xl bg-indigo-50 flex items-center justify-center text-indigo-600 group-hover:scale-110 transition-transform">
                        <Clock size={14} />
                      </div>
                      <span className="text-xs font-bold text-slate-700">{new Date(log.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true })}</span>
                    </div>
                  </td>
                  <td className="px-8 py-5">
                    <div className="flex items-start gap-3">
                      <MapPin size={14} className="text-indigo-400 mt-0.5 shrink-0" />
                      <span className="text-[11px] font-bold text-slate-600 leading-relaxed">
                        {formatLogAddress(log)}
                      </span>
                    </div>
                  </td>
                  <td className="px-8 py-5">
                    <div className="space-y-1">
                      <p className="text-[10px] font-bold text-slate-400 tracking-tight">LAT: <span className="text-slate-700">{log.latitude.toFixed(6)}</span></p>
                      <p className="text-[10px] font-bold text-slate-400 tracking-tight">LNG: <span className="text-slate-700">{log.longitude.toFixed(6)}</span></p>
                    </div>
                  </td>
                  <td className="px-8 py-5 text-center">
                    <div className="flex flex-col items-center gap-1">
                      {(() => {
                        const isOffline = log.isOffline || log.status === 'offline';
                        if (log.isMocked) {
                          return (
                            <span className="px-3 py-1 rounded-full text-[10px] font-bold tracking-widest bg-amber-50 text-amber-600 border border-amber-100">
                              FAKE GPS
                            </span>
                          );
                        } else if (isOffline) {
                          return (
                            <span className="px-3 py-1 rounded-full text-[10px] font-bold tracking-widest bg-orange-50 text-orange-600 border border-orange-100">
                              OFFLINE
                            </span>
                          );
                        } else {
                          return (
                            <span className="px-3 py-1 rounded-full text-[10px] font-bold tracking-widest bg-emerald-50 text-emerald-600 border border-emerald-100">
                              {log.distanceFromPrevious ? `${log.distanceFromPrevious.toFixed(1)}m` : '0m'}
                            </span>
                          );
                        }
                      })()}
                      {log.isMocked && <span className="text-[8px] font-bold text-amber-400">Mocked Location</span>}
                    </div>
                  </td>

                </tr>
              ))}
              {currentLogs.length === 0 && (
                <tr>
                  <td colSpan={4} className="py-24 text-center">
                    <div className="flex flex-col items-center gap-4">
                      <div className="w-16 h-16 bg-slate-50 rounded-full flex items-center justify-center text-slate-200">
                        <MapIcon size={32} />
                      </div>
                      <p className="text-sm font-bold text-slate-400 tracking-tight">No activity logs found for this period</p>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        {totalPages > 1 && (
          <div className="px-8 py-6 bg-slate-50/30 border-t border-slate-50 flex flex-wrap justify-between items-center gap-4">
            <p className="text-[11px] font-bold text-slate-500 m-0">
              Showing <span className="text-slate-900">{indexOfFirstItem + 1}</span> to <span className="text-slate-900">{Math.min(indexOfLastItem, totalCount)}</span> of <span className="text-slate-900">{totalCount}</span> entries
            </p>
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                onClick={() => setCurrentPage(prev => Math.max(prev - 1, 1))}
                disabled={currentPage === 1}
                className="p-2 bg-white border border-slate-100 rounded-xl text-slate-400 hover:text-indigo-600 disabled:opacity-40 transition-all shadow-sm"
              >
                <ChevronLeft size={18} />
              </button>

              {(() => {
                const pages = [];
                if (totalPages <= 7) {
                  for (let i = 1; i <= totalPages; i++) pages.push(i);
                } else if (currentPage <= 4) {
                  pages.push(1, 2, 3, 4, 5, '...', totalPages);
                } else if (currentPage >= totalPages - 3) {
                  pages.push(1, '...', totalPages - 4, totalPages - 3, totalPages - 2, totalPages - 1, totalPages);
                } else {
                  pages.push(1, '...', currentPage - 1, currentPage, currentPage + 1, '...', totalPages);
                }

                return pages.map((pageItem, i) => (
                  pageItem === '...' ? (
                    <span key={`ellipsis-${i}`} className="w-8 h-10 flex items-center justify-center text-xs text-slate-400 font-bold select-none">
                      ...
                    </span>
                  ) : (
                    <button
                      key={`page-${pageItem}`}
                      onClick={() => setCurrentPage(pageItem)}
                      className={`w-10 h-10 rounded-xl text-xs font-bold transition-all ${currentPage === pageItem
                        ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-100'
                        : 'bg-white border border-slate-100 text-slate-500 hover:bg-slate-50'
                      }`}
                    >
                      {pageItem}
                    </button>
                  )
                ));
              })()}

              <button
                onClick={() => setCurrentPage(prev => Math.min(prev + 1, totalPages))}
                disabled={currentPage === totalPages}
                className="p-2 bg-white border border-slate-100 rounded-xl text-slate-400 hover:text-indigo-600 disabled:opacity-40 transition-all shadow-sm"
              >
                <ChevronRight size={18} />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default EmployeeTrackData;
