import {
  Building2,
  Check,
  ChevronDown,
  ClipboardCheck,
  Info,
  Loader2,
  Plus,
  Printer,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Trash2,
  UserCheck,
  Users,
  Warehouse,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import toast from 'react-hot-toast';
import api from '../api/axios';

const getDisplayName = (u) => (u?.name || u?.fullName || 'Unnamed User').trim();

const getInitials = (u) => {
  const name = getDisplayName(u);
  const parts = name.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
};

const ACCENT_STYLES = {
  indigo: {
    ring: 'focus:ring-indigo-500/20 focus:border-indigo-500',
    openBorder: 'border-indigo-500 ring-2 ring-indigo-500/20',
    avatarBg: 'bg-indigo-100 text-indigo-700',
    activeRow: 'bg-indigo-50 text-indigo-900',
    checkIcon: 'text-indigo-600',
    badgeBg: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    headerIcon: 'bg-indigo-100/80 text-indigo-600',
    rowChecked: 'bg-indigo-50/60',
    checkbox: 'text-indigo-600 focus:ring-indigo-500',
    selectedWrap: 'bg-indigo-50/40 border-indigo-100',
    selectedItemBorder: 'border-indigo-200/80',
    selectedName: 'text-indigo-950',
  },
  violet: {
    ring: 'focus:ring-violet-500/20 focus:border-violet-500',
    openBorder: 'border-violet-500 ring-2 ring-violet-500/20',
    avatarBg: 'bg-violet-100 text-violet-700',
    activeRow: 'bg-violet-50 text-violet-900',
    checkIcon: 'text-violet-600',
    badgeBg: 'bg-violet-50 text-violet-700 border-violet-200',
    headerIcon: 'bg-violet-100/80 text-violet-600',
    rowChecked: 'bg-violet-50/60',
    checkbox: 'text-violet-600 focus:ring-violet-500',
    selectedWrap: 'bg-violet-50/40 border-violet-100',
    selectedItemBorder: 'border-violet-200/80',
    selectedName: 'text-violet-950',
  },
  amber: {
    ring: 'focus:ring-amber-500/20 focus:border-amber-500',
    openBorder: 'border-amber-500 ring-2 ring-amber-500/20',
    avatarBg: 'bg-amber-100 text-amber-800',
    activeRow: 'bg-amber-50 text-amber-900',
    checkIcon: 'text-amber-600',
    badgeBg: 'bg-amber-50 text-amber-700 border-amber-200',
    headerIcon: 'bg-amber-100/80 text-amber-600',
    rowChecked: 'bg-amber-50/60',
    checkbox: 'text-amber-600 focus:ring-amber-500',
    selectedWrap: 'bg-amber-50/40 border-amber-100',
    selectedItemBorder: 'border-amber-200/80',
    selectedName: 'text-amber-950',
  },
};

const SearchableEmployeeSelect = ({
  users = [],
  value = '',
  onChange,
  placeholder = 'Select employee...',
  emptyLabel = 'None',
  allowClear = true,
  accent = 'indigo',
  compact = false,
  prefix = '',
}) => {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [menuStyle, setMenuStyle] = useState(null);

  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const searchInputRef = useRef(null);

  const styles = ACCENT_STYLES[accent] || ACCENT_STYLES.indigo;

  const selectedUser = useMemo(
    () => users.find((u) => String(u._id) === String(value)) || null,
    [users, value]
  );

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) =>
        getDisplayName(u).toLowerCase().includes(q) ||
        String(u.employeeIdCode || '').toLowerCase().includes(q) ||
        String(u.role || '').toLowerCase().includes(q)
    );
  }, [users, search]);

  const updateMenuPosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const estimatedHeight = 290;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUpward = spaceBelow < estimatedHeight && rect.top > spaceBelow;
    const width = Math.max(rect.width, 250);
    const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));

    setMenuStyle({
      position: 'fixed',
      left,
      width,
      ...(openUpward
        ? { bottom: window.innerHeight - rect.top + 6 }
        : { top: rect.bottom + 6 }),
      zIndex: 9999,
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    updateMenuPosition();

    const rafId = requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });

    const handleClickOutside = (e) => {
      if (
        triggerRef.current?.contains(e.target) ||
        menuRef.current?.contains(e.target)
      ) {
        return;
      }
      setOpen(false);
    };

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };

    const handleScrollOrResize = (e) => {
      if (menuRef.current && e?.target && menuRef.current.contains(e.target)) {
        return;
      }
      updateMenuPosition();
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);

    return () => {
      cancelAnimationFrame(rafId);
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
    };
  }, [open, updateMenuPosition]);

  const handleToggle = () => {
    setOpen((prev) => {
      if (!prev) setSearch('');
      return !prev;
    });
  };

  const handleSelect = (userId) => {
    onChange(userId);
    setOpen(false);
    setSearch('');
  };

  const handleClear = (e) => {
    e.stopPropagation();
    onChange('');
    setSearch('');
  };

  return (
    <div className="relative w-full">
      <div
        ref={triggerRef}
        role="button"
        tabIndex={0}
        onClick={handleToggle}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handleToggle();
          }
        }}
        className={`w-full flex items-center justify-between gap-2 bg-white border rounded-xl text-left transition-all cursor-pointer select-none ${
          compact ? 'px-2.5 py-1.5 min-h-[36px]' : 'px-3.5 py-2.5 min-h-[42px]'
        } ${
          open
            ? styles.openBorder
            : 'border-slate-200 hover:border-slate-300'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          {selectedUser ? (
            <>
              <span
                className={`rounded-full font-bold flex items-center justify-center shrink-0 ${styles.avatarBg} ${
                  compact ? 'w-5 h-5 text-[10px]' : 'w-6 h-6 text-[11px]'
                }`}
              >
                {getInitials(selectedUser)}
              </span>
              <div className="min-w-0 flex items-center gap-1.5 flex-1">
                {prefix && (
                  <span className="text-[11px] font-semibold text-slate-400 shrink-0">
                    {prefix}
                  </span>
                )}
                <span
                  className={`font-medium text-slate-800 truncate ${
                    compact ? 'text-xs' : 'text-sm'
                  }`}
                >
                  {getDisplayName(selectedUser)}
                </span>
                {selectedUser.employeeIdCode && (
                  <span className="hidden sm:inline-block text-[11px] font-mono text-slate-400 bg-slate-100 px-1.5 py-0.5 rounded shrink-0">
                    {selectedUser.employeeIdCode}
                  </span>
                )}
              </div>
            </>
          ) : (
            <span
              className={`text-slate-400 truncate ${
                compact ? 'text-xs' : 'text-sm'
              }`}
            >
              {placeholder}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {allowClear && selectedUser && (
            <button
              type="button"
              onClick={handleClear}
              className="p-0.5 rounded-md text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
              aria-label="Clear selection"
            >
              <X size={compact ? 13 : 14} />
            </button>
          )}
          <ChevronDown
            size={compact ? 14 : 16}
            className={`text-slate-400 transition-transform duration-150 ${
              open ? 'rotate-180' : ''
            }`}
          />
        </div>
      </div>

      {open &&
        menuStyle &&
        createPortal(
          <div
            ref={menuRef}
            style={menuStyle}
            className="bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden flex flex-col"
          >
            {/* Search input inside dropdown */}
            <div className="p-2 border-b border-slate-100 bg-slate-50/70">
              <div className="relative">
                <Search
                  size={14}
                  className="text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search by name, ID, or role..."
                  className="w-full bg-white border border-slate-200 rounded-lg pl-8 pr-7 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-indigo-400"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                    aria-label="Clear search"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
            </div>

            {/* Dropdown options list */}
            <div className="max-h-56 overflow-y-auto py-1 divide-y divide-slate-50">
              {allowClear && (
                <button
                  type="button"
                  onClick={() => handleSelect('')}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                    !value
                      ? styles.activeRow
                      : 'text-slate-500 hover:bg-slate-50'
                  }`}
                >
                  <span>{emptyLabel}</span>
                  {!value && <Check size={14} className={styles.checkIcon} />}
                </button>
              )}

              {filteredUsers.map((u) => {
                const isSelected = String(u._id) === String(value);
                return (
                  <button
                    key={u._id}
                    type="button"
                    onClick={() => handleSelect(u._id)}
                    className={`w-full flex items-center gap-2.5 px-3 py-2 text-left transition-colors cursor-pointer ${
                      isSelected ? styles.activeRow : 'hover:bg-slate-50'
                    }`}
                  >
                    <span
                      className={`w-6 h-6 rounded-full text-[10px] font-bold flex items-center justify-center shrink-0 ${styles.avatarBg}`}
                    >
                      {getInitials(u)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-slate-800 truncate">
                        {getDisplayName(u)}
                      </div>
                      <div className="text-[11px] text-slate-400 truncate">
                        {[u.employeeIdCode, u.role].filter(Boolean).join(' • ') || 'N/A'}
                      </div>
                    </div>
                    {isSelected && (
                      <Check size={14} className={`${styles.checkIcon} shrink-0`} />
                    )}
                  </button>
                );
              })}

              {filteredUsers.length === 0 && (
                <div className="px-4 py-6 text-center text-xs text-slate-400">
                  No matching employees found.
                </div>
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};

const ManagementApproversSection = ({
  title,
  subtitle,
  accent,
  selectedIds,
  defaultValue,
  defaultLabel,
  defaultPlaceholder,
  searchValue,
  onSearchChange,
  filteredUsers,
  allUsers,
  userMap,
  onToggleUser,
  onDefaultChange,
  getOptionalUser,
  setOptionalUser,
  emptyNotice,
}) => {
  const styles = ACCENT_STYLES[accent] || ACCENT_STYLES.indigo;

  const defaultOptions = useMemo(() => {
    if (selectedIds.length > 0) {
      return selectedIds.map((id) => userMap.get(String(id))).filter(Boolean);
    }
    return allUsers;
  }, [selectedIds, userMap, allUsers]);

  return (
    <section className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
      {/* Header */}
      <div className="px-6 py-4 bg-slate-50/80 border-b border-slate-100 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div
            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${styles.headerIcon}`}
          >
            <ShieldCheck size={18} />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-bold text-slate-800">{title}</h2>
            <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>
          </div>
        </div>
        <span
          className={`px-3 py-1 rounded-full text-xs font-semibold border shrink-0 ${styles.badgeBg}`}
        >
          {selectedIds.length} selected
        </span>
      </div>

      {/* Body: Left (Picker) | Right (Default Fallback + Selected & Optional Delegates) */}
      <div className="p-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Employee Search & Selection Checklist */}
        <div className="lg:col-span-5 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Select Management Users
            </span>
            <span className="text-[11px] text-slate-400">
              {filteredUsers.length} user{filteredUsers.length === 1 ? '' : 's'}
            </span>
          </div>

          <div className="relative">
            <Search
              size={15}
              className="text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            />
            <input
              type="text"
              placeholder="Search by name, ID, or role..."
              value={searchValue}
              onChange={(e) => onSearchChange(e.target.value)}
              className={`w-full bg-slate-50 border border-slate-200 rounded-xl pl-9 pr-9 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:bg-white focus:ring-2 outline-none transition-all ${styles.ring}`}
            />
            {searchValue && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                aria-label="Clear search"
              >
                <X size={14} />
              </button>
            )}
          </div>

          <div className="h-64 overflow-y-auto bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
            {filteredUsers.map((u) => {
              const checked = selectedIds.includes(u._id);
              return (
                <label
                  key={u._id}
                  className={`flex items-center gap-3 px-3.5 py-2.5 cursor-pointer transition-colors ${
                    checked ? styles.rowChecked : 'hover:bg-slate-50'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => onToggleUser(u._id)}
                    className={`w-4 h-4 rounded border-slate-300 shrink-0 ${styles.checkbox}`}
                  />
                  <span
                    className={`w-7 h-7 rounded-full text-[11px] font-bold flex items-center justify-center shrink-0 ${styles.avatarBg}`}
                  >
                    {getInitials(u)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-slate-700 truncate">
                      {getDisplayName(u)}
                    </div>
                    {u.role && (
                      <div className="text-[11px] text-slate-400 truncate capitalize">
                        {u.role.replace(/_/g, ' ')}
                      </div>
                    )}
                  </div>
                  <span className="text-xs text-slate-400 font-mono shrink-0">
                    {u.employeeIdCode || 'N/A'}
                  </span>
                </label>
              );
            })}
            {filteredUsers.length === 0 && (
              <div className="h-full flex items-center justify-center text-xs text-slate-400 p-6">
                No matching users found.
              </div>
            )}
          </div>
        </div>

        {/* Right: Default Fallback + Selected Management Users & Optional Approvers */}
        <div className="lg:col-span-7 flex flex-col gap-4">
          {/* Default Management Approver */}
          <div className="bg-amber-50/70 border border-amber-200/80 rounded-xl p-3.5">
            <label className="flex items-center gap-1.5 text-xs font-bold text-amber-900 mb-2">
              <UserCheck size={14} className="text-amber-600 shrink-0" />
              {defaultLabel}
            </label>
            <SearchableEmployeeSelect
              users={defaultOptions}
              value={defaultValue}
              onChange={onDefaultChange}
              placeholder={defaultPlaceholder}
              emptyLabel="No default fallback selected"
              accent="amber"
            />
            <p className="text-[11px] text-amber-800/80 mt-1.5">
              Used automatically when an employee&apos;s reporting chain has no configured Management user from this list.
            </p>
          </div>

          {/* Selected Users & Optional Approver Mapping */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Configured Approvers &amp; Optional Alternates
              </span>
              <span className="text-[11px] text-slate-400">
                Either Primary or Optional can approve
              </span>
            </div>

            {selectedIds.length === 0 ? (
              <div className="min-h-[168px] flex items-center justify-center p-6 rounded-xl border border-dashed border-slate-200 bg-slate-50/60 text-xs text-slate-500 text-center">
                {emptyNotice}
              </div>
            ) : (
              <div
                className={`space-y-2.5 p-3 border rounded-xl max-h-64 overflow-y-auto ${styles.selectedWrap}`}
              >
                {selectedIds.map((mgtId) => {
                  const emp = userMap.get(String(mgtId));
                  if (!emp) return null;
                  const optId = getOptionalUser(emp._id);
                  const optionalCandidates = allUsers.filter(
                    (cand) => String(cand._id) !== String(emp._id)
                  );
                  return (
                    <div
                      key={`sel-${emp._id}`}
                      className={`flex flex-col sm:flex-row sm:items-center gap-2.5 p-2.5 rounded-xl bg-white border shadow-2xs ${styles.selectedItemBorder}`}
                    >
                      <div className="flex items-center justify-between gap-2 min-w-0 sm:w-48 shrink-0">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-7 h-7 rounded-full text-[11px] font-bold flex items-center justify-center shrink-0 ${styles.avatarBg}`}
                          >
                            {getInitials(emp)}
                          </span>
                          <div className="min-w-0">
                            <div
                              className={`text-xs font-bold truncate ${styles.selectedName}`}
                            >
                              {getDisplayName(emp)}
                            </div>
                            <div className="text-[10px] font-mono text-slate-400 truncate">
                              {emp.employeeIdCode || emp.role || 'N/A'}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onToggleUser(emp._id)}
                          className="p-1 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer shrink-0"
                          aria-label={`Remove ${getDisplayName(emp)}`}
                        >
                          <X size={13} />
                        </button>
                      </div>

                      <div className="flex-1 min-w-0">
                        <SearchableEmployeeSelect
                          users={optionalCandidates}
                          value={optId}
                          onChange={(val) => setOptionalUser(emp._id, val)}
                          placeholder="Optional User: None (Search to assign)"
                          emptyLabel="None (Only primary approver)"
                          accent={accent}
                          compact
                          prefix="Optional:"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};

const StoreConfiguration = () => {
  const [loading, setLoading] = useState(false);
  const [fetching, setFetching] = useState(true);

  const [departments, setDepartments] = useState([]);
  const [users, setUsers] = useState([]);

  const [formData, setFormData] = useState({
    department: '',
    teamLead: '',
    employees: [],
    escalationAllowed: [],
    managementApprovers: [],
    managementApproverDelegates: [],
    defaultManagementApprover: '',
    dcFocInvoiceManagementApprovers: [],
    dcFocInvoiceManagementDelegates: [],
    defaultDcFocInvoiceManagementApprover: '',
    dispatchChecklist: [],
    returnChecklist: [],
    printerTypes: [],
  });

  const [newChecklistItems, setNewChecklistItems] = useState({ dispatch: '', return: '' });
  const [newPrinterType, setNewPrinterType] = useState('');
  const [employeeSearch, setEmployeeSearch] = useState('');
  const [mgtApproverSearch, setMgtApproverSearch] = useState('');
  const [dcMgtApproverSearch, setDcMgtApproverSearch] = useState('');

  const userMap = useMemo(() => {
    const map = new Map();
    users.forEach((u) => {
      if (u?._id) map.set(String(u._id), u);
    });
    return map;
  }, [users]);

  const filteredEmployees = useMemo(() => {
    const q = employeeSearch.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) =>
        getDisplayName(u).toLowerCase().includes(q) ||
        String(u.employeeIdCode || '').toLowerCase().includes(q)
    );
  }, [users, employeeSearch]);

  const filteredMgtApprovers = useMemo(() => {
    const q = mgtApproverSearch.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) =>
        getDisplayName(u).toLowerCase().includes(q) ||
        String(u.employeeIdCode || '').toLowerCase().includes(q) ||
        String(u.role || '').toLowerCase().includes(q)
    );
  }, [users, mgtApproverSearch]);

  const filteredDcMgtApprovers = useMemo(() => {
    const q = dcMgtApproverSearch.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) =>
        getDisplayName(u).toLowerCase().includes(q) ||
        String(u.employeeIdCode || '').toLowerCase().includes(q) ||
        String(u.role || '').toLowerCase().includes(q)
    );
  }, [users, dcMgtApproverSearch]);

  useEffect(() => {
    fetchInitialData();
  }, []);

  const fetchInitialData = async () => {
    setFetching(true);
    try {
      const [depRes, userRes, confRes] = await Promise.all([
        api.get('/departments'),
        api.get('/employees?limit=500'),
        api.get('/store-config').catch(() => ({ data: { data: null } })),
      ]);

      setDepartments(depRes.data?.data || []);
      setUsers(userRes.data?.data || userRes.data?.employees || []);

      const conf = confRes.data?.data;
      if (conf) {
        const normalizeDels = (arr) =>
          Array.isArray(arr)
            ? arr
                .map((d) => ({
                  managementUser: String(d?.managementUser?._id || d?.managementUser || ''),
                  optionalUser: String(d?.optionalUser?._id || d?.optionalUser || ''),
                }))
                .filter((d) => d.managementUser)
            : [];
        setFormData({
          department: conf.department?._id || conf.department || '',
          teamLead: conf.teamLead?._id || conf.teamLead || '',
          employees: conf.employees?.map((e) => e._id || e) || [],
          escalationAllowed: conf.escalationAllowed?.map((e) => e._id || e) || [],
          managementApprovers: conf.managementApprovers?.map((e) => e._id || e) || [],
          managementApproverDelegates: normalizeDels(conf.managementApproverDelegates),
          defaultManagementApprover: String(conf.defaultManagementApprover?._id || conf.defaultManagementApprover || ''),
          dcFocInvoiceManagementApprovers: conf.dcFocInvoiceManagementApprovers?.map((e) => e._id || e) || [],
          dcFocInvoiceManagementDelegates: normalizeDels(conf.dcFocInvoiceManagementDelegates),
          defaultDcFocInvoiceManagementApprover: String(conf.defaultDcFocInvoiceManagementApprover?._id || conf.defaultDcFocInvoiceManagementApprover || ''),
          dispatchChecklist: conf.dispatchChecklist || [],
          returnChecklist: conf.returnChecklist || [],
          printerTypes: Array.isArray(conf.printerTypes) ? conf.printerTypes : [],
        });
      }
    } catch (err) {
      console.error(err);
      toast.error('Failed to load initial data');
    } finally {
      setFetching(false);
    }
  };

  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  const handleMultiSelect = (name, value) => {
    setFormData((prev) => {
      const arr = prev[name];
      const removing = arr.includes(value);
      const nextArr = removing ? arr.filter((id) => id !== value) : [...arr, value];
      const updates = { [name]: nextArr };
      if (removing && name === 'managementApprovers') {
        updates.managementApproverDelegates = (prev.managementApproverDelegates || []).filter(
          (d) => String(d.managementUser) !== String(value)
        );
        if (String(prev.defaultManagementApprover) === String(value)) {
          updates.defaultManagementApprover = '';
        }
      } else if (removing && name === 'dcFocInvoiceManagementApprovers') {
        updates.dcFocInvoiceManagementDelegates = (prev.dcFocInvoiceManagementDelegates || []).filter(
          (d) => String(d.managementUser) !== String(value)
        );
        if (String(prev.defaultDcFocInvoiceManagementApprover) === String(value)) {
          updates.defaultDcFocInvoiceManagementApprover = '';
        }
      }
      return { ...prev, ...updates };
    });
  };

  const getDelegateOptionalUser = (delegateField, managementUserId) => {
    const entry = (formData[delegateField] || []).find(
      (d) => String(d.managementUser) === String(managementUserId)
    );
    return entry?.optionalUser || '';
  };

  const setDelegateOptionalUser = (delegateField, managementUserId, optionalUserId) => {
    setFormData((prev) => {
      const existing = prev[delegateField] || [];
      const filtered = existing.filter((d) => String(d.managementUser) !== String(managementUserId));
      const next = optionalUserId
        ? [...filtered, { managementUser: String(managementUserId), optionalUser: String(optionalUserId) }]
        : filtered;
      return { ...prev, [delegateField]: next };
    });
  };

  const addChecklistItem = (type) => {
    const item = newChecklistItems[type].trim();
    if (!item) return;
    setFormData((prev) => ({
      ...prev,
      [`${type}Checklist`]: [...prev[`${type}Checklist`], item],
    }));
    setNewChecklistItems((prev) => ({ ...prev, [type]: '' }));
  };

  const removeChecklistItem = (type, index) => {
    setFormData((prev) => {
      const list = [...prev[`${type}Checklist`]];
      list.splice(index, 1);
      return { ...prev, [`${type}Checklist`]: list };
    });
  };

  const addPrinterType = () => {
    const val = newPrinterType.trim();
    if (!val) return;
    if (formData.printerTypes.some((p) => p.toLowerCase() === val.toLowerCase())) {
      toast.error('This printer type is already added');
      return;
    }
    setFormData((prev) => ({
      ...prev,
      printerTypes: [...prev.printerTypes, val],
    }));
    setNewPrinterType('');
  };

  const removePrinterType = (index) => {
    setFormData((prev) => {
      const list = [...prev.printerTypes];
      list.splice(index, 1);
      return { ...prev, printerTypes: list };
    });
  };

  const handleSave = async () => {
    if (!formData.department) {
      toast.error('Please select a Store Department');
      return;
    }
    if (!formData.teamLead) {
      toast.error('Please select a Team Lead / Manager');
      return;
    }
    try {
      setLoading(true);
      await api.post('/store-config', formData);
      toast.success('Store configuration saved successfully');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to save configuration');
    } finally {
      setLoading(false);
    }
  };

  if (fetching) {
    return (
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-16 flex flex-col items-center justify-center gap-3 text-slate-500">
        <Loader2 size={28} className="animate-spin text-indigo-600" />
        <p className="text-sm font-medium">Loading store configuration...</p>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 space-y-6 animate-fade-in">
      {/* Page Header */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-start gap-4">
          <div className="w-12 h-12 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-center shrink-0">
            <Warehouse size={22} className="text-indigo-600" />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
              Store Workflow Configuration
            </h1>
            <p className="text-sm text-slate-500 mt-1">
              Configure store leadership, staff, printer types, management approval hierarchies, and checklists.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleSave}
          disabled={loading}
          className="inline-flex items-center justify-center gap-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white px-5 py-2.5 rounded-xl text-sm font-semibold transition-all shadow-sm shadow-indigo-200 shrink-0 cursor-pointer"
        >
          {loading ? <Loader2 size={17} className="animate-spin" /> : <Save size={17} />}
          {loading ? 'Saving...' : 'Save Configuration'}
        </button>
      </div>

      {/* Info Notice */}
      <div className="flex items-start gap-3 bg-indigo-50/70 border border-indigo-100 rounded-xl px-4 py-3 text-xs sm:text-sm text-indigo-900">
        <Info size={16} className="text-indigo-600 shrink-0 mt-0.5" />
        <span>
          Tally Prime server URL, company name, godown name, voucher types, and GST ledgers are managed in{' '}
          <strong className="font-semibold">Tally Configuration</strong>.
        </span>
      </div>

      {/* Section 1: Store Department & Team Lead */}
      <section className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
        <div className="px-6 py-4 bg-slate-50/80 border-b border-slate-100 flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-indigo-100/80 text-indigo-600 flex items-center justify-center shrink-0">
            <Building2 size={18} />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-800">Department &amp; Leadership</h2>
            <p className="text-xs text-slate-500">Primary store department and final store approval authority</p>
          </div>
        </div>

        <div className="p-6 grid grid-cols-1 md:grid-cols-2 gap-6">
          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-2">
              Store Department <span className="text-red-500">*</span>
            </label>
            <select
              name="department"
              value={formData.department}
              onChange={handleChange}
              className="w-full min-h-[42px] bg-white border border-slate-200 hover:border-slate-300 rounded-xl px-3.5 py-2.5 text-sm text-slate-800 focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none transition-all"
            >
              <option value="">Select Store Department</option>
              {departments.map((d) => (
                <option key={d._id} value={d._id}>
                  {d.name}
                </option>
              ))}
            </select>
            <p className="text-xs text-slate-500 mt-1.5">
              Department responsible for material inventory, dispatch, and returns.
            </p>
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-2">
              Team Lead / Manager <span className="text-red-500">*</span>
            </label>
            <SearchableEmployeeSelect
              users={users}
              value={formData.teamLead}
              onChange={(val) => setFormData((prev) => ({ ...prev, teamLead: val }))}
              placeholder="Search and select Team Lead / Manager..."
              emptyLabel="Clear Team Lead selection"
              accent="indigo"
            />
            <p className="text-xs text-slate-500 mt-1.5">
              Performs the final checklist review and approves store dispatch &amp; return vouchers.
            </p>
          </div>
        </div>
      </section>

      {/* Section 2: Store Employees (Left) & Types of Printers (Right) */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        {/* Store Employees Card */}
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden flex flex-col">
          <div className="px-6 py-4 bg-slate-50/80 border-b border-slate-100 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-teal-100/80 text-teal-600 flex items-center justify-center shrink-0">
                <Users size={18} />
              </div>
              <div className="min-w-0">
                <h2 className="text-base font-bold text-slate-800">Store Employees</h2>
                <p className="text-xs text-slate-500 truncate">
                  Staff authorized to handle store tasks &amp; inventory
                </p>
              </div>
            </div>
            <span className="px-3 py-1 rounded-full text-xs font-semibold bg-teal-50 text-teal-700 border border-teal-200 shrink-0">
              {formData.employees.length} selected
            </span>
          </div>

          <div className="p-5 flex-1 flex flex-col gap-4">
            {/* Search Box */}
            <div className="relative">
              <Search size={15} className="text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                placeholder="Search employee by name or ID..."
                value={employeeSearch}
                onChange={(e) => setEmployeeSearch(e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl pl-9 pr-9 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:bg-white focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 outline-none transition-all"
              />
              {employeeSearch && (
                <button
                  type="button"
                  onClick={() => setEmployeeSearch('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                  aria-label="Clear search"
                >
                  <X size={14} />
                </button>
              )}
            </div>

            {/* Selected Chips */}
            {formData.employees.length > 0 && (
              <div className="flex flex-wrap gap-1.5 p-2.5 bg-teal-50/40 border border-teal-100 rounded-xl max-h-24 overflow-y-auto">
                {formData.employees.map((empId) => {
                  const emp = userMap.get(String(empId));
                  if (!emp) return null;
                  return (
                    <span
                      key={`sel-${emp._id}`}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-white text-teal-800 border border-teal-200 shadow-2xs"
                    >
                      {getDisplayName(emp)}
                      <button
                        type="button"
                        onClick={() => handleMultiSelect('employees', emp._id)}
                        className="text-teal-500 hover:text-teal-800 focus:outline-none cursor-pointer"
                        aria-label={`Remove ${getDisplayName(emp)}`}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  );
                })}
              </div>
            )}

            {/* Scrollable Employee List */}
            <div className="h-64 overflow-y-auto bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
              {filteredEmployees.map((u) => {
                const checked = formData.employees.includes(u._id);
                return (
                  <label
                    key={`emp-${u._id}`}
                    className={`flex items-center gap-3 px-3.5 py-2.5 cursor-pointer transition-colors ${
                      checked ? 'bg-teal-50/50' : 'hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => handleMultiSelect('employees', u._id)}
                      className="w-4 h-4 text-teal-600 rounded border-slate-300 focus:ring-teal-500 shrink-0"
                    />
                    <span className="w-7 h-7 rounded-full bg-teal-100 text-teal-700 text-[11px] font-bold flex items-center justify-center shrink-0">
                      {getInitials(u)}
                    </span>
                    <span className="text-sm font-medium text-slate-700 flex-1 truncate">
                      {getDisplayName(u)}
                    </span>
                    <span className="text-xs text-slate-400 font-mono shrink-0">
                      {u.employeeIdCode || 'N/A'}
                    </span>
                  </label>
                );
              })}
              {filteredEmployees.length === 0 && (
                <div className="h-full flex items-center justify-center text-xs text-slate-400 p-6">
                  No matching employees found.
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Types of Printers Card (Right side of Store Employees) */}
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden flex flex-col">
          <div className="px-6 py-4 bg-slate-50/80 border-b border-slate-100 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-sky-100/80 text-sky-600 flex items-center justify-center shrink-0">
                <Printer size={18} />
              </div>
              <div className="min-w-0">
                <h2 className="text-base font-bold text-slate-800">Types of Printers</h2>
                <p className="text-xs text-slate-500 truncate">
                  Printer options available on Material Request forms
                </p>
              </div>
            </div>
            <span className="px-3 py-1 rounded-full text-xs font-semibold bg-sky-50 text-sky-700 border border-sky-200 shrink-0">
              {formData.printerTypes.length} type{formData.printerTypes.length === 1 ? '' : 's'}
            </span>
          </div>

          <div className="p-5 flex-1 flex flex-col gap-4">
            <div className="flex gap-2">
              <input
                type="text"
                value={newPrinterType}
                onChange={(e) => setNewPrinterType(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addPrinterType();
                  }
                }}
                placeholder="e.g., CIJ Printer, TIJ Printer, Laser, TTO..."
                className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:bg-white focus:ring-2 focus:ring-sky-500/20 focus:border-sky-500 outline-none transition-all"
              />
              <button
                type="button"
                onClick={addPrinterType}
                className="inline-flex items-center gap-1.5 bg-sky-600 hover:bg-sky-700 text-white px-4 py-2 rounded-xl text-sm font-semibold transition-colors shrink-0 cursor-pointer"
              >
                <Plus size={16} />
                Add
              </button>
            </div>

            {formData.printerTypes.length > 0 ? (
              <ul className="space-y-2 max-h-[300px] overflow-y-auto pr-0.5">
                {formData.printerTypes.map((item, idx) => (
                  <li
                    key={`printer-${idx}`}
                    className="flex items-center justify-between gap-3 bg-slate-50/80 hover:bg-slate-100/70 px-3.5 py-2.5 rounded-xl border border-slate-200/70 transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-6 h-6 rounded-lg bg-sky-100 text-sky-700 text-xs font-bold flex items-center justify-center shrink-0">
                        {idx + 1}
                      </span>
                      <span className="text-sm text-slate-700 font-medium break-words">
                        {item}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => removePrinterType(idx)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors shrink-0 cursor-pointer"
                      aria-label={`Remove ${item}`}
                    >
                      <Trash2 size={15} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="flex-1 min-h-48 flex items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/50 text-xs text-slate-400 p-6 text-center">
                No printer types added yet. Add printer types above and save configuration.
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Section 3: Material Request Management Approvers */}
      <ManagementApproversSection
        title="Material Request Management Approvers"
        subtitle="Auto-resolved from employee hierarchy for Material Requests, with optional alternate & default fallback"
        accent="indigo"
        selectedIds={formData.managementApprovers}
        defaultValue={formData.defaultManagementApprover}
        defaultLabel="Default Material Request Management User (Hierarchy Fallback)"
        defaultPlaceholder="Search and select default Material Request MG approver..."
        searchValue={mgtApproverSearch}
        onSearchChange={setMgtApproverSearch}
        filteredUsers={filteredMgtApprovers}
        allUsers={users}
        userMap={userMap}
        onToggleUser={(id) => handleMultiSelect('managementApprovers', id)}
        onDefaultChange={(val) =>
          setFormData((prev) => ({ ...prev, defaultManagementApprover: val }))
        }
        getOptionalUser={(mgtId) =>
          getDelegateOptionalUser('managementApproverDelegates', mgtId)
        }
        setOptionalUser={(mgtId, optId) =>
          setDelegateOptionalUser('managementApproverDelegates', mgtId, optId)
        }
        emptyNotice="No Material Request Management users selected yet. Check users on the left to configure them and optionally assign an alternate approver."
      />

      {/* Section 4: DC FOC & Invoice Management Approvers */}
      <ManagementApproversSection
        title="DC FOC & Invoice Management Approvers"
        subtitle="Separate hierarchy Management pool for DC FOC & Invoice conversions, with optional alternate & default fallback"
        accent="violet"
        selectedIds={formData.dcFocInvoiceManagementApprovers}
        defaultValue={formData.defaultDcFocInvoiceManagementApprover}
        defaultLabel="Default DC FOC / Invoice Management User (Hierarchy Fallback)"
        defaultPlaceholder="Search and select default DC FOC / Invoice MG approver..."
        searchValue={dcMgtApproverSearch}
        onSearchChange={setDcMgtApproverSearch}
        filteredUsers={filteredDcMgtApprovers}
        allUsers={users}
        userMap={userMap}
        onToggleUser={(id) => handleMultiSelect('dcFocInvoiceManagementApprovers', id)}
        onDefaultChange={(val) =>
          setFormData((prev) => ({
            ...prev,
            defaultDcFocInvoiceManagementApprover: val,
          }))
        }
        getOptionalUser={(mgtId) =>
          getDelegateOptionalUser('dcFocInvoiceManagementDelegates', mgtId)
        }
        setOptionalUser={(mgtId, optId) =>
          setDelegateOptionalUser('dcFocInvoiceManagementDelegates', mgtId, optId)
        }
        emptyNotice="No separate DC FOC / Invoice Management users selected yet. Until configured, DC FOC & Invoice will fall back to the Material Request Management list above."
      />

      {/* Section 5: Dispatch & Return Checklists */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        {/* Dispatch Checklist Card */}
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden flex flex-col">
          <div className="px-6 py-4 bg-slate-50/80 border-b border-slate-100 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-blue-100/80 text-blue-600 flex items-center justify-center shrink-0">
                <ClipboardCheck size={18} />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-800">Dispatch Checklist</h2>
                <p className="text-xs text-slate-500">Mandatory verification points before outward dispatch</p>
              </div>
            </div>
            <span className="px-3 py-1 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200 shrink-0">
              {formData.dispatchChecklist.length} item{formData.dispatchChecklist.length === 1 ? '' : 's'}
            </span>
          </div>

          <div className="p-5 flex-1 flex flex-col gap-4">
            <div className="flex gap-2">
              <input
                type="text"
                value={newChecklistItems.dispatch}
                onChange={(e) =>
                  setNewChecklistItems((prev) => ({ ...prev, dispatch: e.target.value }))
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addChecklistItem('dispatch');
                  }
                }}
                placeholder="Add dispatch check item..."
                className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-800 placeholder:text-slate-400 focus:bg-white focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none transition-all"
              />
              <button
                type="button"
                onClick={() => addChecklistItem('dispatch')}
                className="inline-flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2.5 rounded-xl text-sm font-semibold transition-colors shrink-0 cursor-pointer"
              >
                <Plus size={16} />
                Add
              </button>
            </div>

            {formData.dispatchChecklist.length > 0 ? (
              <ul className="space-y-2">
                {formData.dispatchChecklist.map((item, idx) => (
                  <li
                    key={`dispatch-${idx}`}
                    className="flex items-center justify-between gap-3 bg-slate-50/80 hover:bg-slate-100/70 px-3.5 py-2.5 rounded-xl border border-slate-200/70 transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-6 h-6 rounded-lg bg-blue-100 text-blue-700 text-xs font-bold flex items-center justify-center shrink-0">
                        {idx + 1}
                      </span>
                      <span className="text-sm text-slate-700 font-medium break-words">{item}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeChecklistItem('dispatch', idx)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors shrink-0 cursor-pointer"
                      aria-label={`Remove ${item}`}
                    >
                      <Trash2 size={15} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="flex-1 min-h-24 flex items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/50 text-xs text-slate-400 p-4 text-center">
                No dispatch checklist items added yet.
              </div>
            )}
          </div>
        </div>

        {/* Return Checklist Card */}
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden flex flex-col">
          <div className="px-6 py-4 bg-slate-50/80 border-b border-slate-100 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-amber-100/80 text-amber-600 flex items-center justify-center shrink-0">
                <RotateCcw size={18} />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-800">Return Checklist</h2>
                <p className="text-xs text-slate-500">Mandatory inspection points when receiving returns</p>
              </div>
            </div>
            <span className="px-3 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200 shrink-0">
              {formData.returnChecklist.length} item{formData.returnChecklist.length === 1 ? '' : 's'}
            </span>
          </div>

          <div className="p-5 flex-1 flex flex-col gap-4">
            <div className="flex gap-2">
              <input
                type="text"
                value={newChecklistItems.return}
                onChange={(e) =>
                  setNewChecklistItems((prev) => ({ ...prev, return: e.target.value }))
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addChecklistItem('return');
                  }
                }}
                placeholder="Add return inspection item..."
                className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-800 placeholder:text-slate-400 focus:bg-white focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500 outline-none transition-all"
              />
              <button
                type="button"
                onClick={() => addChecklistItem('return')}
                className="inline-flex items-center gap-1.5 bg-amber-600 hover:bg-amber-700 text-white px-4 py-2.5 rounded-xl text-sm font-semibold transition-colors shrink-0 cursor-pointer"
              >
                <Plus size={16} />
                Add
              </button>
            </div>

            {formData.returnChecklist.length > 0 ? (
              <ul className="space-y-2">
                {formData.returnChecklist.map((item, idx) => (
                  <li
                    key={`return-${idx}`}
                    className="flex items-center justify-between gap-3 bg-slate-50/80 hover:bg-slate-100/70 px-3.5 py-2.5 rounded-xl border border-slate-200/70 transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-6 h-6 rounded-lg bg-amber-100 text-amber-700 text-xs font-bold flex items-center justify-center shrink-0">
                        {idx + 1}
                      </span>
                      <span className="text-sm text-slate-700 font-medium break-words">{item}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeChecklistItem('return', idx)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors shrink-0 cursor-pointer"
                      aria-label={`Remove ${item}`}
                    >
                      <Trash2 size={15} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="flex-1 min-h-24 flex items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/50 text-xs text-slate-400 p-4 text-center">
                No return checklist items added yet.
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
};

export default StoreConfiguration;
