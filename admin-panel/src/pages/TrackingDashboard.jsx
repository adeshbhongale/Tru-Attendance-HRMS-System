import { AnimatePresence, motion } from 'framer-motion';
import {
  Battery,
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Loader2,
  MapPin,
  Search,
  Wifi,
  WifiOff
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Cell,
  Pie,
  PieChart,
  Tooltip as RechartsTooltip,
  ResponsiveContainer
} from 'recharts';
import api from '../api/axios';
import CalendarPicker from '../components/CalendarPicker';
import socket, { subscribeTracking } from '../socket';

const calculateDistanceMeters = (lat1, lon1, lat2, lon2) => {
  const R = 6371e3;
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dP = ((lat2 - lat1) * Math.PI) / 180;
  const dL = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dP / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dL / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

const findLocationByCoords = (lat, lng, locations = []) => {
  if (lat == null || lng == null || isNaN(lat) || isNaN(lng) || !locations || locations.length === 0) return null;
  let closestDist = Infinity;
  let matched = null;
  for (const loc of locations) {
    if (loc.latitude != null && loc.longitude != null && !isNaN(loc.latitude) && !isNaN(loc.longitude)) {
      const d = calculateDistanceMeters(Number(lat), Number(lng), Number(loc.latitude), Number(loc.longitude));
      const radius = loc.radius && loc.radius > 0 ? Number(loc.radius) : 200;
      if (d <= radius && d < closestDist) {
        closestDist = d;
        matched = loc;
      }
    }
  }
  return matched;
};

const resolveWorkingLocationName = (emp, locations = []) => {
  // 1. If coordinates exist, check if inside any configured location geofence
  const lat = emp.lastKnownLocation?.latitude;
  const lng = emp.lastKnownLocation?.longitude;
  if (lat != null && lng != null && locations?.length > 0) {
    const matched = findLocationByCoords(lat, lng, locations);
    if (matched) return matched.name;
  }

  // 2. If workingPlace was resolved and isn't a generic fallback
  if (emp.workingPlace && emp.workingPlace !== 'Office Main') {
    return emp.workingPlace;
  }

  // 3. Check workingPlaceId lookup in locations
  const wpId = emp.workingPlaceId || emp.user?.workingPlace?._id || emp.user?.workingPlace;
  if (wpId && locations?.length > 0) {
    const loc = locations.find(l => l._id?.toString() === wpId?.toString() || l.name === wpId);
    if (loc) return loc.name;
  }

  // 4. Check user profile workingPlace name
  if (emp.user?.workingPlace?.name) return emp.user.workingPlace.name;

  return emp.workingPlace || locations?.[0]?.name || 'Office Main';
};

const TrackingDashboard = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const getTodayStr = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  // Read date from URL so it survives navigation (back from EmployeeTrackData)
  const [selectedDate, setSelectedDateState] = useState(searchParams.get('date') || getTodayStr());
  const setSelectedDate = (date) => {
    setSelectedDateState(date);
    setSearchParams({ date }, { replace: true });
  };

  useEffect(() => {
    const urlDate = searchParams.get('date');
    if (urlDate && urlDate !== selectedDate) {
      setSelectedDateState(urlDate);
    }
  }, [searchParams]);

  const [showCalendar, setShowCalendar] = useState(false);
  const calendarRef = useRef(null);

  // Location Filter State
  const [selectedLocation, setSelectedLocation] = useState('ALL');

  // Pagination State
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 10;

  const formatDuration = (decimalHours) => {
    if (!decimalHours || decimalHours <= 0) return '0m';
    const totalMinutes = Math.round(decimalHours * 60);
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;
    if (h === 0) return `${m}m`;
    if (m === 0) return `${h}hr`;
    return `${h}hr ${m}m`;
  };

  const shiftDate = (days) => {
    const parts = (selectedDate || getTodayStr()).split('-');
    const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    d.setDate(d.getDate() + days);
    const newDateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    setSelectedDate(newDateStr);
  };

  const fetchTrackingData = useCallback(async (signal) => {
    if (!selectedDate) return;
    try {
      setLoading(true);
      const res = await api.get(`/reports/tracking?date=${selectedDate}`, signal ? { signal } : undefined);
      if (!signal?.aborted && res.data?.success && res.data?.data) {
        setData(res.data.data);
      }
    } catch (err) {
      if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError' || signal?.aborted) return;
      console.error('Failed to load tracking data:', err);
      const msg = err?.response?.data?.message || 'Failed to load tracking data';
      toast.error(msg);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [selectedDate]);

  useEffect(() => {
    const controller = new AbortController();
    fetchTrackingData(controller.signal);
    return () => controller.abort();
  }, [fetchTrackingData]);

  useEffect(() => {
    setCurrentPage(1);
  }, [selectedDate, selectedLocation, searchTerm]);

  useEffect(() => {
    const handleLiveTrackingUpdate = (payload) => {
      if (!payload || !payload.userId) return;
      // Only apply live telemetry socket updates if currently viewing TODAY's date
      const todayStr = getTodayStr();
      if (selectedDate !== todayStr) return;

      setData(prevData => {
        if (!prevData || !prevData.employees) return prevData;

        const updatedEmployees = prevData.employees.map(emp => {
          if (String(emp.user?._id || emp.id) === String(payload.userId)) {
            let workingPlace = emp.workingPlace;
            let workingPlaceId = emp.workingPlaceId;

            if (payload.latitude && payload.longitude && prevData.locations?.length > 0) {
              const matchedLoc = findLocationByCoords(payload.latitude, payload.longitude, prevData.locations);
              if (matchedLoc) {
                workingPlace = matchedLoc.name;
                workingPlaceId = matchedLoc._id;
              }
            }

            return {
              ...emp,
              workingPlace,
              workingPlaceId,
              status: payload.currentStatus || emp.status,
              isOutstation: payload.isOutstation !== undefined ? payload.isOutstation : emp.isOutstation,
              outstationDistanceKm: payload.outstationDistanceKm !== undefined ? payload.outstationDistanceKm : emp.outstationDistanceKm,
              trackingHealth: payload.trackingHealth || emp.trackingHealth,
              trackingHealthReason: payload.trackingHealthReason || emp.trackingHealthReason,
              lastKnownLocation: payload.latitude ? {
                ...emp.lastKnownLocation,
                latitude: payload.latitude,
                longitude: payload.longitude,
                time: payload.timestamp || new Date().toISOString()
              } : emp.lastKnownLocation,
              distance: (() => {
                const prevDist = payload.isCrossDayTransition ? 0 : (Number(emp.distance) || 0);
                const batchDelta = Number(payload.batchDistanceKm) || 0;
                const incoming = payload.totalDistance ?? payload.distance;
                const incomingNum = incoming !== undefined && incoming !== null ? Number(incoming) : 0;
                if (incoming === undefined && batchDelta === 0) return emp.distance;
                return parseFloat(Math.max(prevDist + batchDelta, incomingNum).toFixed(2));
              })(),
              batteryLevel: payload.batteryLevel !== undefined ? payload.batteryLevel : (payload.battery !== undefined ? payload.battery : emp.batteryLevel),
              signalQuality: payload.signalQuality || emp.signalQuality
            };
          }
          return emp;
        });

        return {
          ...prevData,
          employees: updatedEmployees
        };
      });
    };

    const handleOutstationAlert = (payload) => {
      if (!payload || !payload.userId) return;
      setData(prevData => {
        if (!prevData || !prevData.employees) return prevData;
        const targetUserId = String(payload.userId || '');
        const updatedEmployees = prevData.employees.map(emp => {
          const empUserId = String(emp.user?._id || emp.user?.id || emp.id || '');
          if (empUserId && empUserId === targetUserId) {
            return {
              ...emp,
              isOutstation: Boolean(payload.isOutstation),
              outstationDistanceKm: payload.distanceKm || payload.outstationDistanceKm || 0
            };
          }
          return emp;
        });
        return { ...prevData, employees: updatedEmployees };
      });
    };

    socket.on('liveTrackingUpdate', handleLiveTrackingUpdate);
    socket.on('employeeOutstationAlert', handleOutstationAlert);
    // Live GPS is only streamed while this page is open and showing today
    const unsubscribe = selectedDate === getTodayStr() ? subscribeTracking('dashboard') : null;
    return () => {
      unsubscribe?.();
      socket.off('liveTrackingUpdate', handleLiveTrackingUpdate);
      socket.off('employeeOutstationAlert', handleOutstationAlert);
    };
  }, [selectedDate]);

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (calendarRef.current && !calendarRef.current.contains(event.target)) {
        setShowCalendar(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const formatDate = (dateStr) => {
    if (!dateStr) return '';
    const parts = String(dateStr).split('T')[0].split('-');
    if (parts.length === 3) {
      return `${parts[2]}/${parts[1]}/${parts[0]}`;
    }
    return String(dateStr);
  };

  const getLocalDateObj = (dateStr) => {
    if (!dateStr) return new Date();
    const parts = String(dateStr).split('T')[0].split('-').map(Number);
    if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2])) {
      return new Date(parts[0], parts[1] - 1, parts[2]);
    }
    return new Date();
  };

  const getStatusIcon = (status) => {
    if (status === 'online') return <Wifi className="text-emerald-500" size={16} />;
    if (status === 'poor signal') return <Wifi className="text-amber-500" size={16} />;
    return <WifiOff className="text-slate-400" size={16} />;
  };

  const getHealthBadge = (health, reason) => {
    let classes = 'bg-emerald-50 text-emerald-600 border border-emerald-100';
    let label = 'Healthy';

    switch (health) {
      case 'healthy':
        classes = 'bg-emerald-50 text-emerald-600 border border-emerald-100';
        label = 'Healthy';
        break;
      case 'recovering':
        classes = 'bg-amber-50 text-amber-600 border border-amber-100 animate-pulse';
        label = 'Recovering';
        break;
      case 'weak_gps':
        classes = 'bg-orange-50 text-orange-600 border border-orange-100';
        label = 'Weak GPS';
        break;
      case 'gps_lost':
        classes = 'bg-rose-50 text-rose-600 border border-rose-100';
        label = 'GPS Lost';
        break;
      case 'permission_lost':
        classes = 'bg-purple-50 text-purple-600 border border-purple-100';
        label = 'Permission Lost';
        break;
      case 'battery_optimized':
        classes = 'bg-yellow-50 text-yellow-600 border border-yellow-100';
        label = 'Optimized';
        break;
      case 'service_restarting':
        classes = 'bg-blue-50 text-blue-600 border border-blue-100';
        label = 'Restarting';
        break;
      default:
        classes = 'bg-slate-50 text-slate-500 border border-slate-100';
        label = health || 'Healthy';
    }

    return (
      <span
        className={`px-1.5 py-0.5 rounded text-[8px] font-bold tracking-wider ${classes}`}
        title={reason || ''}
      >
        {label.toUpperCase()}
      </span>
    );
  };

  const connectivityChartData = [
    { name: 'Online', value: data?.stats?.connectivity?.online || 0, color: '#10b981' },
    { name: 'Poor Signal', value: data?.stats?.connectivity?.poorSignal || 0, color: '#f59e0b' },
    { name: 'Offline', value: data?.stats?.connectivity?.offline || 0, color: '#cbd5e1' }
  ];

  const todayStr = getTodayStr();
  const isFuture = selectedDate > todayStr;
  const weekOffs = data?.weeklyOffs || ['Sunday'];
  const dayName = getLocalDateObj(selectedDate).toLocaleDateString('en-US', { weekday: 'long' });
  const isWeekOff = weekOffs.includes(dayName);
  const shouldSkipAbsent = isWeekOff || isFuture;
  const presenceChartData = [
    { name: 'Present', value: data?.stats?.presence?.present || 0, color: '#10b981' },
    { name: 'Absent', value: shouldSkipAbsent ? 0 : (data?.stats?.presence?.absent || 0), color: '#f43f5e' },
    { name: 'On Leave', value: data?.stats?.presence?.onLeave || 0, color: '#f59e0b' },
    { name: 'Neutral', value: data?.stats?.presence?.neutral || 0, color: '#6366f1' }
  ];

  const geofenceChartData = [
    { name: 'Inside', value: data?.stats?.geofence?.inside || 0, color: '#6366f1' },
    { name: 'Outside', value: data?.stats?.geofence?.outside || 0, color: '#f43f5e' }
  ];

  const DonutChart = ({ title, chartData, total }) => (
    <div className="bg-white p-6 rounded-[2rem] border border-slate-100 shadow-sm">
      <h4 className="text-[11px] font-bold text-slate-400  mb-6 tracking-widest">{title}</h4>
      <div className="h-48 w-full min-h-[150px] relative flex items-center justify-center">
        <ResponsiveContainer width="99%" height="100%" minWidth={1} minHeight={150} debounce={50}>
          <PieChart>
            <Pie
              data={chartData}
              innerRadius={60}
              outerRadius={80}
              paddingAngle={5}
              dataKey="value"
            >
              {chartData.map((entry, index) => (
                <Cell key={`cell-${index}`} fill={entry.color} />
              ))}
            </Pie>
            <RechartsTooltip />
          </PieChart>
        </ResponsiveContainer>
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-center pointer-events-none">
          <p className="text-2xl font-bold text-slate-800">{total}</p>
          <p className="text-[10px] font-bold text-slate-400 ">TOTAL</p>
        </div>
      </div>
      <div className="mt-4 space-y-2">
        {chartData.map((item, idx) => (
          <div key={idx} className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="w-2 h-2 rounded-full" style={{ backgroundColor: item.color }} />
              <span className="text-[11px] font-bold text-slate-500">{item.name}</span>
            </div>
            <span className="text-[11px] font-bold text-slate-800">{item.value}</span>
          </div>
        ))}
      </div>
    </div>
  );

  const filteredEmployees = data?.employees?.filter(emp => {
    // Only show employees who punched in on that date (exclude unpunched / absent users)
    const hasPunchedIn = Boolean(emp.punchInTime || (emp.attendanceStatus && ['Present', 'Late', 'Half Day'].includes(emp.attendanceStatus)));
    if (!hasPunchedIn) return false;

    const matchesSearch = (emp.user?.name || '').toLowerCase().includes(searchTerm.toLowerCase());
    const matchesLocation = selectedLocation === 'ALL' ||
      emp.workingPlaceId === selectedLocation ||
      emp.workingPlaceId?._id === selectedLocation ||
      emp.workingPlaceId?.toString() === selectedLocation ||
      emp.workingPlace === selectedLocation ||
      emp.user?.workingPlace?._id?.toString() === selectedLocation ||
      emp.user?.workingPlace?.name === selectedLocation;
    return matchesSearch && matchesLocation;
  }) || [];

  const totalPages = Math.ceil(filteredEmployees.length / itemsPerPage);
  const paginatedEmployees = filteredEmployees.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);

  return (
    <div className="w-full max-w-full overflow-x-hidden space-y-6 md:space-y-8 animate-fade-up">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
          <h2 className="text-2xl md:text-3xl font-bold text-slate-900 tracking-tight m-0">Tracking Dashboard</h2>
          <p className="text-slate-600 font-bold text-[13px] mt-1">Monitor live attendance and telemetry</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center bg-white border border-slate-200 rounded-2xl shadow-sm p-1">
            <button
              onClick={() => shiftDate(-1)}
              title="Previous Day"
              className="p-2 hover:bg-slate-100 text-slate-500 hover:text-indigo-600 rounded-xl transition-all"
            >
              <ChevronLeft size={16} />
            </button>
            <div className="relative" ref={calendarRef}>
              <button
                onClick={() => setShowCalendar(!showCalendar)}
                className="flex items-center gap-2 px-3 py-1.5 hover:bg-slate-50 rounded-xl transition-all"
              >
                <Calendar size={16} className="text-indigo-600 shrink-0" />
                <span className="text-xs md:text-sm font-bold text-slate-700">{formatDate(selectedDate)}</span>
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
                      selectedDate={selectedDate}
                      onSelect={(date) => {
                        setSelectedDate(date);
                        setShowCalendar(false);
                        setCurrentPage(1);
                      }}
                      onClose={() => setShowCalendar(false)}
                    />
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
            <button
              onClick={() => shiftDate(1)}
              title="Next Day"
              className="p-2 hover:bg-slate-100 text-slate-500 hover:text-indigo-600 rounded-xl transition-all"
            >
              <ChevronRight size={16} />
            </button>
          </div>
          {selectedDate !== getTodayStr() && (
            <button
              onClick={() => {
                setSelectedDate(getTodayStr());
                setCurrentPage(1);
              }}
              className="px-3 py-2 bg-indigo-50 hover:bg-indigo-100 text-indigo-600 text-xs font-bold rounded-2xl transition-all shadow-sm shrink-0"
            >
              Today
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        <DonutChart
          title="Online/Offline Status"
          chartData={connectivityChartData}
          total={data?.stats?.total || 0}
        />
        <DonutChart
          title="Staff Presence"
          chartData={presenceChartData}
          total={shouldSkipAbsent ? (data?.stats?.total || 0) - (data?.stats?.presence?.absent || 0) : (data?.stats?.total || 0)}
        />
        <DonutChart
          title="Inside/Outside Geofence"
          chartData={geofenceChartData}
          total={data?.stats?.presence?.present || 0}
        />
      </div>

      <div className="w-full max-w-full bg-white rounded-[2.5rem] border border-slate-100 shadow-sm overflow-hidden">
        <div className="p-6 md:p-8 border-b border-slate-50 flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
          <div>
            <h3 className="text-xl font-bold text-slate-900 tracking-tight m-0">Present Today</h3>
            <p className="text-slate-400 text-[10px] font-bold mt-1">Live staff location status</p>
          </div>
          <div className="flex flex-col sm:flex-row items-center gap-3 w-full md:w-auto">
            {data?.locations && data.locations.length > 0 && (
              <select
                value={selectedLocation}
                onChange={(e) => {
                  setSelectedLocation(e.target.value);
                  setCurrentPage(1);
                }}
                className="w-full sm:w-auto bg-slate-50 border-2 border-transparent focus:border-indigo-100 focus:bg-white px-4 py-3 rounded-2xl outline-none text-xs font-bold text-slate-800 transition-all cursor-pointer"
              >
                <option value="ALL">🏢 All Working Places ({data.locations.length})</option>
                {data.locations.map(loc => (
                  <option key={loc._id} value={loc._id}>📍 {loc.name}</option>
                ))}
              </select>
            )}
            <div className="relative w-full md:w-80">
              <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
              <input
                type="text"
                placeholder="Search employee by name..."
                value={searchTerm}
                onChange={(e) => {
                  setSearchTerm(e.target.value);
                  setCurrentPage(1);
                }}
                className="w-full bg-slate-50 border-2 border-transparent focus:border-indigo-100 focus:bg-white pl-12 pr-4 py-3 rounded-2xl outline-none transition-all text-sm font-bold text-slate-800"
              />
            </div>
          </div>
        </div>

        <div className="w-full overflow-x-auto scrollbar-thin scrollbar-thumb-slate-200 scrollbar-track-transparent">
          <table className="w-full min-w-[1050px] text-left border-collapse">
            <thead>
              <tr className="bg-slate-50/50">
                <th className="px-3 py-3 text-[10px] font-bold text-slate-400 border-b border-slate-100 text-center whitespace-nowrap">Name & Place</th>
                <th className="px-3 py-3 text-[10px] font-bold text-slate-400 border-b border-slate-100 text-center whitespace-nowrap">Contact</th>
                <th className="px-3 py-3 text-[10px] font-bold text-slate-400 border-b border-slate-100 text-center whitespace-nowrap">Last Known Location</th>
                <th className="px-3 py-3 text-[10px] font-bold text-slate-400 border-b border-slate-100 text-center whitespace-nowrap">Telemetry</th>
                <th className="px-3 py-3 text-[10px] font-bold text-slate-400 border-b border-slate-100 text-center whitespace-nowrap">Distance (km)</th>
                <th className="px-3 py-3 text-[10px] font-bold text-slate-400 border-b border-slate-100 text-center whitespace-nowrap">Stops / Time</th>
                <th className="px-3 py-3 text-[10px] font-bold text-slate-400 border-b border-slate-100 text-center whitespace-nowrap">Adherence</th>
                <th className="px-3 py-3 text-[10px] font-bold text-slate-400 border-b border-slate-100 text-center whitespace-nowrap">Worked</th>
                <th className="px-3 py-3 text-[10px] font-bold text-slate-400 border-b border-slate-100 text-center whitespace-nowrap">Tracking Health</th>
                <th className="px-3 py-3 text-[10px] font-bold text-slate-400 border-b border-slate-100 text-center whitespace-nowrap">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {loading && !data ? (
                <tr>
                  <td colSpan="10" className="px-6 py-20 text-center">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <Loader2 className="animate-spin text-indigo-600" size={32} />
                      <p className="text-slate-400 text-xs font-bold">Loading tracking data...</p>
                    </div>
                  </td>
                </tr>
              ) : paginatedEmployees.length === 0 ? (
                <tr>
                  <td colSpan="10" className="px-6 py-20 text-center">
                    <p className="text-slate-400 font-bold text-sm">No punched-in employees found for this date matching your filters.</p>
                  </td>
                </tr>
              ) : (
                paginatedEmployees.map((emp) => (
                  <tr key={emp.id} className="hover:bg-slate-50/50 transition-colors group">
                    <td className="px-2 py-2 whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <div
                          onClick={() => navigate(`/track-data/${emp.user._id}?date=${selectedDate}`)}
                          className="w-7 h-7 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center font-bold text-[12px] cursor-pointer hover:scale-110 transition-transform overflow-hidden shadow-sm shrink-0"
                        >
                          {emp.user?.profileImage ? (
                            <img src={emp.user.profileImage} alt="" className="w-full h-full object-cover" />
                          ) : emp.user?.name?.charAt(0)}
                        </div>
                        <div
                          onClick={() => navigate(`/track-data/${emp.user._id}?date=${selectedDate}`)}
                          className="cursor-pointer group/name min-w-0"
                        >
                          <p className="text-sm font-bold text-slate-900 group-hover/name:text-indigo-600 transition-colors">{emp.user?.name}</p>
                          <div className="flex items-center gap-1.5 mt-0.5">
                            {emp.user?.department && (
                              <span className="text-[10px] text-slate-400 font-bold">
                                {emp.user.department}
                              </span>
                            )}
                            <span className="text-[9px] font-extrabold text-indigo-700 bg-indigo-50/80 px-1.5 py-0.5 rounded border border-indigo-100">
                              {resolveWorkingLocationName(emp, data?.locations)}
                            </span>
                          </div>
                          {emp.isOutstation && (
                            <div className="mt-1">
                              <span className="text-[9px] font-bold text-purple-700 bg-purple-50 px-1.5 py-0.5 rounded border border-purple-200 inline-block">
                                Outstation ({emp.outstationDistanceKm || 0} km)
                              </span>
                            </div>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="px-2 py-2 whitespace-nowrap">
                      <span className="text-[10px] font-bold text-slate-500">{emp.user?.mobile}</span>
                    </td>
                    <td className="px-2 py-2 max-w-[180px] min-w-0">
                      <div className="flex items-center gap-1 min-w-0 flex-nowrap">
                        <MapPin size={10} className="text-indigo-400 shrink-0" />
                        <p className="text-[10px] font-bold text-slate-700 " title={String(emp.lastKnownLocation?.address || 'Location unknown')}>
                          {emp.lastKnownLocation?.address || 'Location unknown'}
                        </p>
                        <span className="text-[8px] font-bold text-slate-400 bg-slate-50 px-1 py-0.5 rounded shrink-0">
                          {emp.lastKnownLocation?.time ? new Date(emp.lastKnownLocation.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Never'}
                        </span>
                      </div>
                    </td>
                    <td className="px-2 py-2 whitespace-nowrap">
                      <div className="flex items-center gap-1.5 justify-center">
                        {emp.batteryLevel !== null && emp.batteryLevel !== undefined ? (
                          <span className="text-[9px] font-extrabold flex items-center gap-0.5 shrink-0">
                            <Battery
                              size={10}
                              className={
                                emp.batteryLevel > 50
                                  ? 'text-emerald-500'
                                  : emp.batteryLevel > 20
                                    ? 'text-amber-500'
                                    : 'text-rose-500'
                              }
                            />
                            <span className={
                              emp.batteryLevel > 50
                                ? 'text-emerald-600'
                                : emp.batteryLevel > 20
                                  ? 'text-amber-600'
                                  : 'text-rose-600'
                            }>
                              {emp.batteryLevel}%
                            </span>
                          </span>
                        ) : (
                          <span className="text-[8px] text-slate-400 font-bold shrink-0">NA</span>
                        )}
                        <span className={`px-1 py-0.5 rounded text-[8px] font-bold shrink-0 ${emp.signalQuality === 'strong'
                          ? 'bg-emerald-50 text-emerald-600'
                          : emp.signalQuality === 'weak'
                            ? 'bg-amber-50 text-amber-600'
                            : 'bg-rose-50 text-rose-600'
                          }`}>
                          {emp.signalQuality || 'strong'}
                        </span>
                      </div>
                    </td>
                    <td className="px-2 py-2 text-center whitespace-nowrap">
                      <div className="flex items-center gap-1 justify-center">
                        <span className="text-[10px] font-bold text-slate-800 shrink-0">
                          {`${(emp.distance || 0).toFixed(2)} km`}
                        </span>
                        <button
                          onClick={() => navigate(`/track-route/${emp.user?._id}?date=${selectedDate}`)}
                          className="text-[9px] font-bold text-indigo-600 hover:underline shrink-0"
                        >
                          (View Route)
                        </button>
                      </div>
                    </td>
                    <td className="px-2 py-2 text-center whitespace-nowrap">
                      <div className="flex items-center gap-1 justify-center">
                        <span className="text-[10px] font-bold text-slate-800 shrink-0">
                          {emp.stops || 0} stops
                        </span>
                        <span className="text-[9px] font-bold text-slate-400 shrink-0">
                          ({emp.travelTime ? `${Math.round(emp.travelTime)}m` : '0m'})
                        </span>
                      </div>
                    </td>
                    <td className="px-2 py-2 whitespace-nowrap">
                      <div className="flex justify-center">
                        <span className={`px-2 py-0.5 rounded-full text-[8px] font-bold tracking-widest ${emp.isOutside ? 'bg-rose-50 text-rose-600 border border-rose-100' : 'bg-emerald-50 text-emerald-600 border border-emerald-100'}`}>
                          {emp.isOutside ? 'OUTSIDE' : 'INSIDE'}
                        </span>
                      </div>
                    </td>
                    <td className="px-2 py-2 text-center whitespace-nowrap">
                      <span className="text-[10px] font-bold text-emerald-600">
                        {formatDuration(emp.workingHours)}
                      </span>
                    </td>
                    <td className="px-2 py-2 text-center text-[7px] whitespace-nowrap">
                      {getHealthBadge(emp.trackingHealth, emp.trackingHealthReason)}
                    </td>
                    <td className="px-2 py-2 whitespace-nowrap">
                      <div className="flex items-center gap-1 justify-center">
                        {getStatusIcon(emp.status)}
                        <span className={`text-[9px] font-bold capitalize ${emp.status === 'online' ? 'text-emerald-600' : emp.status === 'poor signal' ? 'text-amber-600' : 'text-slate-400'}`}>
                          {emp.status}
                        </span>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="p-6 border-t border-slate-50 flex items-center justify-between bg-slate-50/30">
          <p className="text-[10px] font-bold text-slate-400 ">
            Page {currentPage} of {totalPages || 1}
          </p>
          <div className="flex gap-2">
            <button
              onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
              disabled={currentPage === 1}
              className="p-2.5 rounded-xl border border-slate-200 text-slate-400 hover:bg-white hover:text-indigo-600 disabled:opacity-30 disabled:cursor-not-allowed transition-all shadow-sm"
            >
              <ChevronLeft size={16} />
            </button>
            <button
              onClick={() => setCurrentPage(prev => Math.min(totalPages, prev + 1))}
              disabled={currentPage === totalPages || totalPages === 0}
              className="p-2.5 rounded-xl border border-slate-200 text-slate-400 hover:bg-white hover:text-indigo-600 disabled:opacity-30 disabled:cursor-not-allowed transition-all shadow-sm"
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default TrackingDashboard;
