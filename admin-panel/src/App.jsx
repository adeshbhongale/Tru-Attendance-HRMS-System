import { Building2, LayoutGrid, Menu } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Toaster } from 'react-hot-toast';
import { useSelector } from 'react-redux';
import { Navigate, Route, BrowserRouter as Router, Routes, useLocation, useNavigate } from 'react-router-dom';
import api from './api/axios';
import Sidebar from './components/Sidebar';
import socket from './socket';

// Pages
import AdminConsole from './pages/AdminConsole';
import AiAnalytics from './pages/AiAnalytics';
import Attendance from './pages/Attendance';
import BarcodeDetail from './pages/BarcodeDetail';
import BarcodeViewAll from './pages/BarcodeViewAll';
import Customers from './pages/Customers';
import CustomerVisitDashboard from './pages/CustomerVisitDashboard';
import CustomerVisitReports from './pages/CustomerVisitReports';
import Dashboard from './pages/Dashboard';
import Departments from './pages/Departments';
import Designations from './pages/Designations';
import EmployeeDetails from './pages/EmployeeDetails';
import Employees from './pages/Employees';
import EmployeeTrackData from './pages/EmployeeTrackData';
import EmployeeTrackRoute from './pages/EmployeeTrackRoute';
import ExpenseDashboardPage from './pages/ExpenseDashboardPage';
import ExpenseReportPage from './pages/ExpenseReportPage';
import ExpenseManagement from './pages/ExpenseManagement';
import PettyCashManagement from './pages/PettyCashManagement';
import Holidays from './pages/Holidays';
import LeaveDashboard from './pages/LeaveDashboard';
import Leaves from './pages/Leaves';
import LeaveTypes from './pages/LeaveTypes';
import Login from './pages/Login';
import MaterialMovementAudit from './pages/MaterialMovementAudit';
import MaterialMovementDashboardPage from './pages/MaterialMovementDashboardPage';
import MaterialReports from './pages/MaterialReports';
import OrgChart from './pages/OrgChart';
import OutstationDashboard from './pages/OutstationDashboard';
import PayrollPage from './pages/PayrollPage';
import PendingApprovals from './pages/PendingApprovals';
import Products from './pages/Products';
import Profile from './pages/Profile';
import Reports from './pages/Reports';
import RolePermissions from './pages/RolePermissions';
import Shifts from './pages/Shifts';
import ShiftSetup from './pages/ShiftSetup';
import SuperAdminConsole from './pages/SuperAdminConsole';
import MobileAppControl from './pages/MobileAppControl';
import TrackingDashboard from './pages/TrackingDashboard';
import TransactionDetailPage from './pages/TransactionDetailPage';
import Vendors from './pages/Vendors';
import WeekOffs from './pages/WeekOffs';
import WorkingPlaces from './pages/WorkingPlaces';
import StoreConfiguration from './pages/StoreConfiguration';
import TallyConfiguration from './pages/TallyConfiguration';

// Notifications System
import AdminNotifications from './pages/notifications/AdminNotifications';
import AllNotifications from './pages/notifications/AllNotifications';
import CreateNotification from './pages/notifications/CreateNotification';
import NotificationAnalytics from './pages/notifications/NotificationAnalytics';
import NotificationReports from './pages/notifications/NotificationReports';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Provider } from 'react-redux';
import { store } from './store';

const queryClient = new QueryClient();

const AppContent = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { isAuthenticated, user } = useSelector((state) => state.auth);
  const userRole = (user?.role || '').trim().toLowerCase().replace(/[-\s]/g, '_');
  const userRoleCode = (user?.roleCode || '').trim().toUpperCase().replace(/[-\s]/g, '_');
  const isSuperAdmin = userRole === 'superadmin' || userRole === 'super_admin' || userRoleCode === 'TCSA1' || user?.scope === 'GLOBAL';
  const isCompanyAdmin = userRole === 'company_admin' || userRole === 'companyadmin' || userRole === 'admin' || userRoleCode === 'TCCA1';
  const isHRAdmin = userRole === 'hr_admin' || userRole === 'hr' || userRoleCode === 'HR_ADMIN';
  const isStoreAdmin = userRole === 'store_admin' || userRole === 'store' || userRole === 'store_manager' || userRoleCode === 'STORE_ADMIN';
  const isAccountAdmin = userRole === 'account_admin' || userRole === 'accounts_admin' || userRole === 'accounts' || userRole === 'finance' || userRoleCode === 'ACCOUNT_ADMIN' || userRoleCode === 'ACCOUNTS_ADMIN';

  // 9 Office setup pages allowed for HR Admin (and company/platform admin)
  const canAccessHRSetup = isSuperAdmin || isCompanyAdmin || isHRAdmin;

  // System Administration, Role Permissions, Mobile Control & Store Config (Blocked for HR Admin)
  const canAccessAdminConsole = isSuperAdmin || isCompanyAdmin;
  const canAccessRolePermissions = isSuperAdmin || isCompanyAdmin;
  const canAccessMobileControl = isSuperAdmin;
  const canAccessStoreConfig = isSuperAdmin || isCompanyAdmin || isStoreAdmin;
  const canAccessTallyConfig = isSuperAdmin || isCompanyAdmin || isStoreAdmin || isAccountAdmin;

  // Master Data & Material Movement routes (Blocked for HR Admin)
  const canAccessCustomers = isSuperAdmin || isCompanyAdmin || isStoreAdmin || isAccountAdmin;
  const canAccessVendors = isSuperAdmin || isCompanyAdmin || isStoreAdmin || isAccountAdmin;
  const canAccessProducts = isSuperAdmin || isCompanyAdmin || isStoreAdmin || isAccountAdmin;
  const canAccessMMActivityLog = isSuperAdmin || isCompanyAdmin || isStoreAdmin;
  const canAccessMaterialMovement = isSuperAdmin || isCompanyAdmin || isStoreAdmin;
  const canAccessMaterialReports = isSuperAdmin || isCompanyAdmin || isStoreAdmin || isAccountAdmin;
  const canAccessAdminNotifications = (isSuperAdmin || isCompanyAdmin || isHRAdmin) && !isAccountAdmin && !isStoreAdmin;
  const canAccessExpenseDashboard = (isSuperAdmin || isCompanyAdmin || isHRAdmin || isAccountAdmin) && !isStoreAdmin;

  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const toggleSidebar = () => setIsSidebarOpen(!isSidebarOpen);

  const [companies, setCompanies] = useState([]);
  const [selectedCompanyId, setSelectedCompanyId] = useState(() => localStorage.getItem('selectedCompanyId') || '');

  useEffect(() => {
    if (!isAuthenticated) {
      setSelectedCompanyId('');
      setCompanies([]);
      try {
        socket?.disconnect();
      } catch (_) {}
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (!isAuthenticated || !isSuperAdmin) return;
    const controller = new AbortController();
    const fetchCompanies = async () => {
      try {
        const res = await api.get('/admin/console/companies', { signal: controller.signal });
        if (!controller.signal.aborted) {
          setCompanies(res.data.data || []);
        }
      } catch (_) { }
    };
    fetchCompanies();
    return () => controller.abort();
  }, [isAuthenticated, isSuperAdmin]);

  const handleSelectCompany = (comp) => {
    if (!comp) {
      localStorage.removeItem('selectedCompanyId');
      localStorage.removeItem('selectedCompanyName');
      localStorage.removeItem('selectedCompanyCode');
      setSelectedCompanyId('');
      navigate('/super-admin-console');
      window.location.reload();
      return;
    }
    localStorage.setItem('selectedCompanyId', comp._id);
    localStorage.setItem('selectedCompanyName', comp.name);
    localStorage.setItem('selectedCompanyCode', comp.code);
    setSelectedCompanyId(comp._id);
    window.location.reload();
  };

  return (
    <div className="flex min-h-screen bg-slate-100/50">
      {isAuthenticated && (
        <Sidebar isOpen={isSidebarOpen} toggleSidebar={toggleSidebar} />
      )}

      <main className={`flex-1 min-w-0 ${isAuthenticated ? 'p-3 md:p-4 lg:p-5' : ''}`}>
        {isAuthenticated && (
          <header className="flex flex-col xl:flex-row justify-between items-start xl:items-center gap-4 mb-4 animate-fade-up">
            <div className="flex items-center gap-3 w-full xl:w-auto">
              <button
                onClick={toggleSidebar}
                className="lg:hidden p-2.5 bg-white border border-slate-200 rounded-xl text-slate-600 hover:bg-slate-50 transition-colors shadow-sm"
              >
                <Menu size={20} />
              </button>
              {isSuperAdmin && selectedCompanyId && (
                <div className="flex items-center gap-3 flex-wrap bg-white border border-indigo-200 p-2 px-4 rounded-2xl shadow-sm w-full xl:w-auto">
                  <div className="flex items-center gap-2">
                    <Building2 size={18} className="text-indigo-600" />
                    <span className="text-xs font-extrabold text-slate-500 tracking-wider">Workspace:</span>
                  </div>
                  <select
                    value={selectedCompanyId}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!val) {
                        handleSelectCompany(null);
                      } else {
                        const targetComp = companies.find(c => c._id === val);
                        if (targetComp) handleSelectCompany(targetComp);
                      }
                    }}
                    className="px-3 py-1.5 bg-indigo-50 text-indigo-900 font-extrabold text-xs rounded-xl border border-indigo-200 focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
                  >
                    {companies.map((c) => (
                      <option key={c._id} value={c._id}>
                        {c.name} ({c.code})
                      </option>
                    ))}
                  </select>
                  <button
                    onClick={() => handleSelectCompany(null)}
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs rounded-xl transition-all shadow-xs"
                    title="View All Tenant Companies & Company Admins Directory"
                  >
                    <LayoutGrid size={14} />
                    <span>Company Directory</span>
                  </button>
                </div>
              )}
            </div>
          </header>
        )}

        <div className={isAuthenticated ? "relative" : ""}>
          <Routes>
            <Route path="/login" element={!isAuthenticated ? <Login /> : <Navigate to="/" />} />

            <Route path="/" element={isAuthenticated ? (isSuperAdmin && !selectedCompanyId ? <Navigate to="/super-admin-console" /> : <Dashboard />) : <Navigate to="/login" />} />
            <Route path="/pending-approvals" element={isAuthenticated ? <PendingApprovals /> : <Navigate to="/login" />} />
            <Route path="/employees" element={isAuthenticated ? <Employees /> : <Navigate to="/login" />} />
            <Route path="/attendance" element={isAuthenticated ? <Attendance /> : <Navigate to="/login" />} />
            <Route path="/reports" element={isAuthenticated ? (!isStoreAdmin ? <Reports /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/leaves" element={isAuthenticated ? <LeaveDashboard /> : <Navigate to="/login" />} />
            <Route path="/leaves/requests" element={isAuthenticated ? <Leaves /> : <Navigate to="/login" />} />
            <Route path="/shifts" element={isAuthenticated ? <Shifts /> : <Navigate to="/login" />} />
            <Route path="/shift-setup" element={isAuthenticated ? (canAccessHRSetup ? <ShiftSetup /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/departments" element={isAuthenticated ? (canAccessHRSetup ? <Departments /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/designations" element={isAuthenticated ? (canAccessHRSetup ? <Designations /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/working-places" element={isAuthenticated ? (canAccessHRSetup ? <WorkingPlaces /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/leave-types" element={isAuthenticated ? (canAccessHRSetup ? <LeaveTypes /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/leave-policies" element={isAuthenticated ? (canAccessHRSetup ? <LeaveTypes /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/holidays" element={isAuthenticated ? (canAccessHRSetup ? <Holidays /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/week-offs" element={isAuthenticated ? (canAccessHRSetup ? <WeekOffs /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/role-permissions" element={isAuthenticated ? (canAccessRolePermissions ? <RolePermissions /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/super-admin-console" element={isAuthenticated ? (isSuperAdmin ? <SuperAdminConsole /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/store-configuration" element={isAuthenticated ? (canAccessStoreConfig ? <StoreConfiguration /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/tally-configuration" element={isAuthenticated ? (canAccessTallyConfig ? <TallyConfiguration /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/mobile-app-control" element={isAuthenticated ? (canAccessMobileControl ? <MobileAppControl /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/admin-console" element={isAuthenticated ? (canAccessAdminConsole ? <AdminConsole /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/org-chart" element={isAuthenticated ? <OrgChart /> : <Navigate to="/login" />} />
            <Route path="/profile" element={isAuthenticated ? <Profile /> : <Navigate to="/login" />} />
            <Route path="/ai-analytics" element={isAuthenticated ? <AiAnalytics /> : <Navigate to="/login" />} />
            <Route path="/tracking-dashboard" element={isAuthenticated ? (!isStoreAdmin ? <TrackingDashboard /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/outstation-dashboard" element={isAuthenticated ? (canAccessHRSetup ? <OutstationDashboard /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/employee/:userId" element={isAuthenticated ? <EmployeeDetails /> : <Navigate to="/login" />} />
            <Route path="/track-route/:userId" element={isAuthenticated ? (!isStoreAdmin ? <EmployeeTrackRoute /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/track-data/:userId" element={isAuthenticated ? (!isStoreAdmin ? <EmployeeTrackData /> : <Navigate to="/" />) : <Navigate to="/login" />} />

            {/* Customer & Master routes */}
            <Route path="/customers" element={isAuthenticated ? (canAccessCustomers ? <Customers /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/vendors" element={isAuthenticated ? (canAccessVendors ? <Vendors /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/products" element={isAuthenticated ? (canAccessProducts ? <Products /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/materials" element={<Navigate to="/products" replace />} />
            <Route path="/material-activity-log" element={isAuthenticated ? (canAccessMMActivityLog ? <MaterialMovementAudit /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/visits-dashboard" element={isAuthenticated ? <CustomerVisitDashboard /> : <Navigate to="/login" />} />
            <Route path="/visits-reports" element={isAuthenticated ? <CustomerVisitReports /> : <Navigate to="/login" />} />

            {/* Material Movement routes */}
            <Route path="/material-movement-dashboard" element={isAuthenticated ? (canAccessMaterialMovement ? <MaterialMovementDashboardPage /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/material-reports" element={isAuthenticated ? (canAccessMaterialReports ? <MaterialReports /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/transactions/:id" element={isAuthenticated ? (canAccessMaterialMovement ? <TransactionDetailPage /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/barcodes/:barcode" element={isAuthenticated ? (canAccessMaterialMovement ? <BarcodeDetail /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/barcodes/:barcode/view-all" element={isAuthenticated ? (canAccessMaterialMovement ? <BarcodeViewAll /> : <Navigate to="/" />) : <Navigate to="/login" />} />

            {/* Notification routes */}
            <Route path="/notifications" element={isAuthenticated ? (canAccessHRSetup ? <AllNotifications /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/notifications/dashboard" element={isAuthenticated ? (canAccessHRSetup ? <NotificationAnalytics /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/notifications/all" element={isAuthenticated ? (canAccessHRSetup ? <AllNotifications /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/notifications/create" element={isAuthenticated ? (canAccessHRSetup ? <CreateNotification /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/notifications/reports" element={isAuthenticated ? (canAccessHRSetup ? <NotificationReports /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/admin-notifications" element={isAuthenticated ? (canAccessAdminNotifications ? <AdminNotifications /> : <Navigate to="/" />) : <Navigate to="/login" />} />

            {/* Expense Management & Dashboard */}
            <Route path="/payroll" element={isAuthenticated ? (canAccessHRSetup ? <PayrollPage /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/expense-management" element={isAuthenticated ? (canAccessHRSetup ? <ExpenseManagement /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/expense-dashboard" element={isAuthenticated ? (canAccessExpenseDashboard ? <ExpenseDashboardPage /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/expenses-dashboard" element={isAuthenticated ? (canAccessExpenseDashboard ? <ExpenseDashboardPage /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/expense-reports" element={isAuthenticated ? (canAccessExpenseDashboard ? <ExpenseReportPage /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/expense-report" element={isAuthenticated ? (canAccessExpenseDashboard ? <ExpenseReportPage /> : <Navigate to="/" />) : <Navigate to="/login" />} />
            <Route path="/petty-cash" element={isAuthenticated ? (canAccessExpenseDashboard ? <PettyCashManagement /> : <Navigate to="/" />) : <Navigate to="/login" />} />

            <Route path="*" element={<Navigate to="/" />} />
          </Routes>
        </div>
      </main>
    </div>
  );
};

function App() {
  return (
    <Provider store={store}>
      <QueryClientProvider client={queryClient}>
        <Router>
          <Toaster position="top-right" />
          <AppContent />
        </Router>
      </QueryClientProvider>
    </Provider>
  );
}

export default App;
