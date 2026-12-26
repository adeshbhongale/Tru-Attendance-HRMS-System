import { useSelector } from 'react-redux';

export const useActiveRole = () => {
  const userFromRedux = useSelector((state) => state.auth?.user);
  let user = userFromRedux;

  if (!user) {
    try {
      const stored = localStorage.getItem('user');
      if (stored && stored !== 'undefined') {
        user = JSON.parse(stored);
      }
    } catch (_) {}
  }
  
  const rawRole = (user?.role || '').trim().toLowerCase().replace(/[-\s]/g, '_');
  const roleCode = (user?.roleCode || '').trim().toUpperCase();
  const isSuper = rawRole === 'superadmin' || rawRole === 'super_admin' || roleCode === 'TCSA1' || user?.scope === 'GLOBAL';
  const role = isSuper ? 'super_admin' : rawRole;
  const adminType = (user?.departmentAdminType || '').trim().toLowerCase() || null;
  let label = '';

  if (isSuper) label = 'Super Admin';
  else if (role === 'company_admin' || role === 'companyadmin' || role === 'admin' || roleCode === 'TCCA1') label = 'Company Admin';
  else if (role === 'store_admin' || role === 'store' || role === 'store_manager') label = 'Store Admin';
  else if (role === 'account_admin' || role === 'accounts_admin' || role === 'accounts' || role === 'finance') label = 'Accounts Admin';
  else if (role === 'hr_admin' || role === 'hr') label = 'HR Admin';
  else if (role === 'team_lead') label = 'Team Lead';
  else if (role === 'department_admin') {
    if (adminType === 'store') label = 'Store Admin';
    else if (adminType === 'accounts') label = 'Accounts Admin';
    else if (adminType === 'management') label = 'Management Admin';
    else label = 'Dept Admin';
  }

  return { role, rawRole, roleCode, adminType, label };
};

export default useActiveRole;
