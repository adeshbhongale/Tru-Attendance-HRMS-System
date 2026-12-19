import AsyncStorage from '@react-native-async-storage/async-storage';
import { AlertCircle, Camera, Check, CheckCircle2, ChevronDown, FileText, Paperclip, Search, Send, ShieldCheck, Trash2, User, X } from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import materialApi from '../api/materialApi';
import GeoCameraModal from '../components/GeoCameraModal';
import MaterialHeader from '../components/MaterialHeader';
import MaterialImageZoomModal from '../components/MaterialImageZoomModal';
import {
  FormScreenShell,
  FormContextCard,
  FormSectionCard,
  FormField,
  FormStickyFooter,
  FormHeaderBadge,
  formStyles,
  FORM_UI,
} from '../components/MaterialFormUI';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { filterEligibleHandlers, extractUsersArray } from '../utils/handlerFilter';

const TransferMaterialScreen = ({ route, navigation }) => {
  const barcodeStr = (route && route.params && route.params.barcode) || '';
  const [currentUser, setCurrentUser] = useState(null);
  const [employees, setEmployees] = useState([]);
  const [storeTeamLead, setStoreTeamLead] = useState(null);
  const [targetUserId, setTargetUserId] = useState('');
  const [managementApproverId, setManagementApproverId] = useState('');
  const [remarks, setRemarks] = useState('');
  const [isCrossDept, setIsCrossDept] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [error, setError] = useState('');
  const [barcodeDetail, setBarcodeDetail] = useState(null);
  const [capturedPhotos, setCapturedPhotos] = useState([]);
  const [photoMeta, setPhotoMeta] = useState(null);
  const [zoomPhoto, setZoomPhoto] = useState(null);
  const [cameraModalVisible, setCameraModalVisible] = useState(false);
  const [materialCondition, setMaterialCondition] = useState('good');
  const [customCondition, setCustomCondition] = useState('');
  const [transferDocuments, setTransferDocuments] = useState([]);

  // Dropdown expansion toggles & search terms
  const [targetDropdownOpen, setTargetDropdownOpen] = useState(false);
  const [mgmtDropdownOpen, setMgmtDropdownOpen] = useState(false);
  const [conditionDropdownOpen, setConditionDropdownOpen] = useState(false);
  const [targetSearch, setTargetSearch] = useState('');
  const [mgmtSearch, setMgmtSearch] = useState('');

  const MATERIAL_CONDITION_OPTIONS = [
    { value: 'good', label: 'Good', color: '#16a34a' },
    { value: 'defective', label: 'Defective', color: '#dc2626' },
    { value: 'damaged', label: 'Damaged', color: '#d97706' },
    { value: 'no_document', label: 'No Document', color: '#7c3aed' },
    { value: 'other', label: 'Other', color: '#475569' },
  ];
  const selectedConditionObj =
    MATERIAL_CONDITION_OPTIONS.find((opt) => opt.value === materialCondition) || null;

  useEffect(() => {
    loadData();
  }, [barcodeStr]);

  const loadData = async () => {
    try {
      // 0. Load logged in user
      const userStr = await AsyncStorage.getItem('user');
      let loggedUser = null;
      if (userStr) {
        loggedUser = JSON.parse(userStr);
        setCurrentUser(loggedUser);
      }

      // 1. Fetch employee master list and Store Team Lead (for shared handler dropdown exclusion)
      const [empRes, storeRes] = await Promise.all([
        materialApi.getUsers(),
        materialApi.getStoreEmployees().catch(() => null),
      ]);
      const list = extractUsersArray(empRes);
      setEmployees(list);
      setStoreTeamLead(storeRes?.data?.teamLead || storeRes?.teamLead || null);

      // 2. Fetch Barcode Details
      if (barcodeStr) {
        const bcRes = await materialApi.getBarcodeDetail(barcodeStr);
        setBarcodeDetail(bcRes);
      }
    } catch (err) {
      console.warn('Error loading data for transfer:', err);
    }
  };

  const bc =
    (barcodeDetail && barcodeDetail.barcode) ||
    (barcodeDetail && barcodeDetail.data && barcodeDetail.data.barcode) ||
    barcodeDetail;

  const currentOwnerObj = (bc && (bc.currentCustodian || bc.owner)) || {};
  const currentOwnerName =
    (currentOwnerObj && typeof currentOwnerObj === 'object' && (currentOwnerObj.name || currentOwnerObj.fullName)) ||
    (bc && bc.owner && typeof bc.owner === 'object' && (bc.owner.name || bc.owner.fullName)) ||
    (bc && bc.transaction && bc.transaction.requester && typeof bc.transaction.requester === 'object' && (bc.transaction.requester.name || bc.transaction.requester.fullName)) ||
    'NA';
  const getDeptValue = (deptObj) => {
    if (!deptObj) return '';
    if (typeof deptObj === 'string') {
      if (!deptObj.match(/^[0-9a-fA-F]{24}$/)) return deptObj;
      return '';
    }
    if (typeof deptObj === 'object') {
      if (deptObj.name) return deptObj.name;
      if (deptObj.department) return getDeptValue(deptObj.department);
    }
    return '';
  };

  const currentOwnerDept =
    (currentOwnerObj && getDeptValue(currentOwnerObj.department)) ||
    (bc && bc.transaction && bc.transaction.requester && getDeptValue(bc.transaction.requester.department)) ||
    (bc && bc.ownerDepartment && getDeptValue(bc.ownerDepartment)) ||
    (bc && bc.currentDepartment && getDeptValue(bc.currentDepartment)) ||
    'Store';

  // Helper to identify if an employee is the current owner or the logged in user
  const isCurrentOwnerOrUser = (emp) => {
    if (!emp) return true;
    const empId = String(emp._id || emp.id || '').trim();
    const currentUserId = String(currentUser?._id || currentUser?.id || currentUser?.user?._id || currentUser?.user?.id || '').trim();
    const ownerId = String(
      (typeof currentOwnerObj === 'object' ? (currentOwnerObj?._id || currentOwnerObj?.id) : currentOwnerObj) ||
      (typeof bc?.owner === 'object' ? bc?.owner?._id : bc?.owner) ||
      (typeof bc?.currentCustodian === 'object' ? bc?.currentCustodian?._id : bc?.currentCustodian) ||
      ''
    ).trim();

    if (empId && currentUserId && empId === currentUserId) return true;
    if (empId && ownerId && empId === ownerId) return true;

    const empEmail = (emp.email || '').toLowerCase().trim();
    const currentEmail = (currentUser?.email || currentUser?.user?.email || '').toLowerCase().trim();
    if (empEmail && currentEmail && empEmail === currentEmail) return true;

    const empName = (emp.fullName || emp.name || '').toLowerCase().trim();
    const currentName = (currentUser?.fullName || currentUser?.name || currentUser?.user?.fullName || currentUser?.user?.name || '').toLowerCase().trim();
    const ownerNameStr = (typeof currentOwnerName === 'string' ? currentOwnerName : '').toLowerCase().trim();
    if (empName && currentName && empName === currentName) return true;
    if (empName && ownerNameStr && empName === ownerNameStr && ownerNameStr !== 'na') return true;

    return false;
  };

  // Get real material name from barcode detail (e.g. "laser encoder")
  const getMaterialName = () => {
    if (bc) {
      // 1. Transaction materials check first (catalog item name e.g. "laser encoder")
      if (bc.transaction && Array.isArray(bc.transaction.materials)) {
        const mat = bc.transaction.materials.find((m) =>
          m && Array.isArray(m.barcodes) && m.barcodes.some((b) => {
            const bCode = typeof b === 'string' ? b : (b && b.barcode);
            return bCode === barcodeStr;
          })
        );
        if (mat && mat.name && !mat.name.match(/^(BAR|RDC|BC)-/i) && mat.name !== barcodeStr) {
          return mat.name;
        }
        if (bc.transaction.materials[0] && bc.transaction.materials[0].name && !bc.transaction.materials[0].name.match(/^(BAR|RDC|BC)-/i) && bc.transaction.materials[0].name !== barcodeStr) {
          return bc.transaction.materials[0].name;
        }
      }

      // 2. bc.materialName if it's an actual item name (not barcode code)
      if (bc.materialName && !bc.materialName.match(/^(BAR|RDC|BC)-/i) && bc.materialName !== barcodeStr) {
        return bc.materialName;
      }

      // 3. bc.material object
      if (bc.material && typeof bc.material === 'object') {
        if (bc.material.name && !bc.material.name.match(/^(BAR|RDC|BC)-/i)) return bc.material.name;
        if (bc.material.materialName && !bc.material.materialName.match(/^(BAR|RDC|BC)-/i)) return bc.material.materialName;
      }

      if (bc.name && !bc.name.match(/^(BAR|RDC|BC)-/i) && bc.name !== barcodeStr) {
        return bc.name;
      }
    }

    if (barcodeDetail && barcodeDetail.materialName && !barcodeDetail.materialName.match(/^(BAR|RDC|BC)-/i)) {
      return barcodeDetail.materialName;
    }

    return bc ? (bc.barcode || barcodeStr || 'Material') : 'Loading material...';
  };

  const getDeptDetails = (obj) => {
    if (!obj) return { id: '', name: '' };
    let dObj = obj;
    if (obj.department) dObj = obj.department;
    if (obj.ownerDepartment) dObj = obj.ownerDepartment;
    if (obj.currentDepartment) dObj = obj.currentDepartment;

    if (typeof dObj === 'object') {
      return {
        id: (dObj._id || dObj.id || '').toString(),
        name: (dObj.name || '').toString().toLowerCase().trim(),
      };
    }
    if (typeof dObj === 'string') {
      if (dObj.match(/^[0-9a-fA-F]{24}$/)) {
        return { id: dObj, name: '' };
      }
      return { id: '', name: dObj.toLowerCase().trim() };
    }
    return { id: '', name: '' };
  };

  const getOwnerDeptDetails = () => {
    // 1. Check logged-in user in full employees list (has populated department)
    const myId = String(currentUser?._id || currentUser?.id || currentUser?.user?._id || currentUser?.user?.id || '');
    const meInEmp = employees.find((e) => e && String(e._id || e.id) === myId);
    if (meInEmp) {
      const dMe = getDeptDetails(meInEmp);
      if (dMe.id || dMe.name) return dMe;
    }

    const dUser = getDeptDetails(currentUser) || getDeptDetails(currentUser?.user);
    if (dUser.id || dUser.name) return dUser;

    const d1 = getDeptDetails(currentOwnerObj);
    if (d1.id || d1.name) return d1;

    const d2 = getDeptDetails(bc && bc.transaction && bc.transaction.requester);
    if (d2.id || d2.name) return d2;

    const d3 = getDeptDetails(bc && bc.ownerDepartment);
    if (d3.id || d3.name) return d3;

    const d4 = getDeptDetails(bc && bc.currentDepartment);
    if (d4.id || d4.name) return d4;

    const d5 = getDeptDetails(bc && bc.transaction && bc.transaction.department);
    if (d5.id || d5.name) return d5;

    return { id: '', name: '' };
  };

  // Handle target employee selection and compulsory cross-department detection
  const handleSelectTargetUser = (empId) => {
    setTargetUserId(empId);
    setTargetDropdownOpen(false);

    const selectedEmp = employees.find(
      (e) => e && ((e._id || e.id) === empId || String(e._id || e.id) === String(empId))
    );

    if (selectedEmp) {
      const ownerDept = getOwnerDeptDetails();
      const targetDept = getDeptDetails(selectedEmp);

      let isDifferent = false;

      // 1. If both have valid IDs, compare IDs
      if (ownerDept.id && targetDept.id) {
        isDifferent = ownerDept.id.toString() !== targetDept.id.toString();
      }
      // 2. If both have names, compare names
      else if (ownerDept.name && targetDept.name) {
        isDifferent = ownerDept.name.toLowerCase().trim() !== targetDept.name.toLowerCase().trim();
      }
      // 3. Otherwise default to same department (false)
      else {
        isDifferent = false;
      }

      setIsCrossDept(isDifferent);
      if (isDifferent) {
        const autoMgr = getDirectReportingManager() || reportingManagersList[0] || null;
        setManagementApproverId(autoMgr ? (autoMgr._id || autoMgr.id) : '');
      } else {
        setManagementApproverId('');
      }
    } else {
      setIsCrossDept(false);
      setManagementApproverId('');
    }
  };

  const handleGeoCaptured = (uploadData) => {
    if (uploadData && typeof uploadData === 'object' && uploadData.photoUrl) {
      setCapturedPhotos((prev) => [...prev, uploadData.photoUrl]);
      setPhotoMeta(uploadData.coordinates || uploadData.metadata);
    }
  };

  const handleRemovePhoto = (index) => {
    setCapturedPhotos((prev) => prev.filter((_, i) => i !== index));
  };

  const [uploadingDoc, setUploadingDoc] = useState(false);

  const pickDocumentFromDevice = useCallback(async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
        multiple: false,
      });

      if (result.canceled || (!result.assets && !result.uri)) return;

      const picked = result.assets ? result.assets[0] : result;
      const fileUri = picked.uri;
      const fileName = picked.name || `Document_${Date.now()}`;
      const fileType = picked.mimeType || picked.type || 'application/octet-stream';

      if (!fileUri) {
        Alert.alert('Error', 'Could not read the selected file.');
        return;
      }

      setUploadingDoc(true);

      const formData = new FormData();
      formData.append('file', { uri: fileUri, name: fileName, type: fileType });

      let uploadedUrl = '';
      try {
        const upRes = await materialApi.uploadFile(formData);
        if (upRes && upRes.url) uploadedUrl = upRes.url;
      } catch (upErr) {
        console.warn('Document upload error:', upErr.message);
      }

      const finalUrl = uploadedUrl || fileUri;
      setTransferDocuments((prev) => [
        ...prev,
        {
          url: finalUrl,
          name: fileName,
          type: fileType.split('/').pop() || 'file',
          mime: fileType,
          uploadedAt: new Date().toISOString(),
        },
      ]);

      if (!uploadedUrl) {
        Alert.alert('Upload Notice', 'Document saved locally. It will be included when you submit.');
      }
    } catch (err) {
      console.warn('Document picker error:', err);
      Alert.alert('Error', 'Failed to pick document. Please try again.');
    } finally {
      setUploadingDoc(false);
    }
  }, []);

  const capturePhotoWithCamera = useCallback(async () => {
    try {
      const { status } = await ImagePicker.requestCameraPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert('Permission Denied', 'Camera permission is required to capture photos.');
        return;
      }

      const result = await ImagePicker.launchCameraAsync({
        quality: 0.8,
        allowsEditing: false,
      });

      if (result.canceled || !result.assets || result.assets.length === 0) return;

      const asset = result.assets[0];
      const fileUri = asset.uri;
      const fileName = `TransferDocPhoto_${Date.now()}.jpg`;
      const fileType = asset.mimeType || 'image/jpeg';

      setUploadingDoc(true);

      const formData = new FormData();
      formData.append('file', { uri: fileUri, name: fileName, type: fileType });

      let uploadedUrl = '';
      try {
        const upRes = await materialApi.uploadFile(formData);
        if (upRes && upRes.url) uploadedUrl = upRes.url;
      } catch (upErr) {
        console.warn('Photo upload error:', upErr.message);
      }

      const finalUrl = uploadedUrl || fileUri;
      setTransferDocuments((prev) => [
        ...prev,
        {
          url: finalUrl,
          name: fileName,
          type: 'image',
          mime: fileType,
          uploadedAt: new Date().toISOString(),
        },
      ]);

      if (!uploadedUrl) {
        Alert.alert('Upload Notice', 'Photo saved locally. It will be included when you submit.');
      }
    } catch (err) {
      console.warn('Camera capture error:', err);
      Alert.alert('Error', 'Failed to capture photo. Please try again.');
    } finally {
      setUploadingDoc(false);
    }
  }, []);

  const handlePickDocument = useCallback(() => {
    Alert.alert(
      'Attach Document / Photo',
      'Select how you would like to attach your document:',
      [
        {
          text: '📄 Upload Document (Any Format)',
          onPress: pickDocumentFromDevice,
        },
        {
          text: '📷 Capture Live Photo',
          onPress: capturePhotoWithCamera,
        },
        {
          text: 'Cancel',
          style: 'cancel',
        },
      ]
    );
  }, [pickDocumentFromDevice, capturePhotoWithCamera]);

  const handleRemoveDocument = (index) => {
    setTransferDocuments((prev) => prev.filter((_, i) => i !== index));
  };

  const handleSubmitTransfer = async () => {
    if (submitting || isSubmitted) return;
    if (!targetUserId) {
      setError('Please select a target recipient employee.');
      return;
    }
    if (!materialCondition) {
      setError('Please select the material condition before submitting.');
      return;
    }
    if (materialCondition === 'other' && !customCondition.trim()) {
      setError('Please enter the material condition when "Other" is selected.');
      return;
    }
    if (!remarks.trim()) {
      setError('Remarks / Reason is required.');
      return;
    }
    if (capturedPhotos.length === 0) {
      setError('Please capture at least one Live GeoCamera photo before sending transfer request.');
      return;
    }
    const resolvedReportingManagerId =
      managementApproverId ||
      (reportingManagersList[0] && (reportingManagersList[0]._id || reportingManagersList[0].id)) ||
      '';
    if (isCrossDept && !resolvedReportingManagerId) {
      setError('Reporting Manager is not assigned for your account.');
      return;
    }

    setError('');
    setSubmitting(true);

    try {
      const payload = {
        barcode: barcodeStr || (bc && bc.barcode),
        targetUserId,
        toUser: targetUserId,
        remarks: remarks.trim() + (isCrossDept ? ' [Cross-Dept: Requires Reporting Manager Approval]' : ''),
        requiresMgmtApproval: isCrossDept,
        requiresApproval: isCrossDept,
        managementApprover: isCrossDept ? resolvedReportingManagerId : undefined,
        materialCondition: materialCondition === 'other' ? customCondition.trim() : (materialCondition || 'good'),
        documents: transferDocuments,
        gps: photoMeta
          ? { lat: photoMeta.latitude || photoMeta.lat || 18.5204, lng: photoMeta.longitude || photoMeta.lng || 73.8567 }
          : { lat: 18.5204, lng: 73.8567 },
        photos: capturedPhotos.map((url) => ({ url, capturedAt: new Date().toISOString() })),
      };

      const res = await materialApi.transferBarcode(payload);
      if (res && res.success !== false && (res.transfer || res.data || res.success || (res.message && res.message.toLowerCase().includes('success')))) {
        setIsSubmitted(true);
        console.log('✅ Transfer Submitted Successfully & Saved in DB:', res);
        // Reset form states
        setTargetUserId('');
        setRemarks('');
        setCustomCondition('');
        setCapturedPhotos([]);
        setTransferDocuments([]);
        setManagementApproverId('');
        setIsCrossDept(false);

        Alert.alert(
          'Transfer Submitted',
          isCrossDept
            ? 'Cross-department transfer initiated! Request sent to Reporting Manager for approval.'
            : 'Transfer request submitted successfully! Request sent to recipient for acceptance.',
          [
            {
              text: 'OK',
              onPress: () => {
                navigation.replace('BarcodeDetailScreen', { barcode: barcodeStr || (bc && bc.barcode) });
              },
            },
          ]
        );
      } else {
        setError((res && res.message) || 'Transfer request failed.');
      }
    } catch (err) {
      setError(
        (err.response && err.response.data && err.response.data.message) || err.message || 'Transfer request failed.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const getEmpDeptName = (emp) => {
    if (!emp || !emp.department) return 'No Dept';
    if (typeof emp.department === 'object' && emp.department.name) {
      return emp.department.name;
    }
    if (typeof emp.department === 'string' && !emp.department.match(/^[0-9a-fA-F]{24}$/)) {
      return emp.department;
    }
    return 'No Dept';
  };

  // Filtered target employees: uses shared handler dropdown user list (excludes Store TL, web admins, BOD/CEO, current user/owner; A-Z sorted)
  const availableTargetEmployees = filterEligibleHandlers(employees, {
    currentUser,
    requester: currentOwnerObj,
    storeTeamLead,
  })
    .filter((emp) => emp && !isCurrentOwnerOrUser(emp))
    .filter((emp) => {
      if (!targetSearch.trim()) return true;
      const q = targetSearch.toLowerCase().trim();
      const name = (emp.fullName || emp.name || '').toLowerCase();
      const empId = (emp.employeeId || emp.employeeIdCode || '').toLowerCase();
      const dept = getEmpDeptName(emp).toLowerCase();
      const email = (emp.email || '').toLowerCase();
      return name.includes(q) || empId.includes(q) || dept.includes(q) || email.includes(q);
    });

  // Exclude VPs, Management, BOD/CEO, and Company Web Admins from Reporting Manager selection
  const isVPOrManagementOrWebAdmin = (emp) => {
    if (!emp) return true;
    const roleLower = String(emp.role || '').toLowerCase().trim();
    const roleCodeUpper = String(emp.roleCode || '').toUpperCase().trim();
    const adminTypeLower = String(emp.departmentAdminType || emp.adminType || '').toLowerCase().trim();
    const desig = String(emp.designation || '').trim();
    const catLower = String(emp.category || emp.levelCategory || emp.effectiveCategory || '').toLowerCase().trim();
    const dName = getEmpDeptName(emp).toLowerCase();

    if (
      emp.isSuperAdmin === true ||
      ['super_admin', 'superadmin', 'company_admin', 'hr_admin', 'store_admin', 'account_admin', 'accounts_admin', 'department_admin', 'admin', 'management', 'bod', 'ceo', 'director'].includes(roleLower) ||
      ['management'].includes(adminTypeLower) ||
      catLower === 'management' ||
      dName.includes('management') ||
      roleCodeUpper.startsWith('TCMN') ||
      roleCodeUpper.startsWith('TCDI') ||
      ['TCSA1', 'TCCA1', 'TCSTR1', 'TCACC1', 'TCACC2', 'TCSF2A'].includes(roleCodeUpper) ||
      /\b(vp|avp|vice\s*president|ceo|bod|board\s+of\s+director|director|super\s*admin|company\s*admin|hr\s*admin|store\s*admin|account\s*admin)\b/i.test(desig)
    ) {
      return true;
    }
    return false;
  };

  // Resolve sender's direct Reporting Manager (reportsTo / reportingTo) if not a VP/Management/Web Admin
  const getDirectReportingManager = () => {
    const myId = String(currentUser?._id || currentUser?.id || currentUser?.user?._id || currentUser?.user?.id || '').trim();
    const meInEmp = employees.find((e) => e && String(e._id || e.id) === myId);
    const rawMgr =
      meInEmp?.reportsTo ||
      meInEmp?.reportingTo ||
      currentUser?.reportsTo ||
      currentUser?.reportingTo ||
      currentUser?.user?.reportsTo ||
      currentUser?.user?.reportingTo ||
      currentOwnerObj?.reportsTo ||
      currentOwnerObj?.reportingTo ||
      null;
    const mgrId = String(typeof rawMgr === 'object' ? (rawMgr?._id || rawMgr?.id || '') : (rawMgr || '')).trim();
    if (!mgrId) return null;
    const mgrEmp = employees.find((e) => e && String(e._id || e.id) === mgrId);
    if (!mgrEmp || isCurrentOwnerOrUser(mgrEmp) || isVPOrManagementOrWebAdmin(mgrEmp)) return null;
    return mgrEmp;
  };

  // Collect all user IDs referenced as a direct reporting manager (reportsTo / reportingTo)
  const referencedManagerIds = new Set(
    employees
      .map((e) => {
        const r = e?.reportsTo || e?.reportingTo;
        return String(typeof r === 'object' ? (r?._id || r?.id || '') : (r || '')).trim();
      })
      .filter(Boolean)
  );

  const directReportingManager = getDirectReportingManager();

  // Cross-department approver: ONLY the sender's own Reporting Manager (fallback: same-department reporting manager / TL if no direct reportsTo)
  const ownerDeptInfo = getOwnerDeptDetails();
  const isSameDepartmentAsOwner = (emp) => {
    const empDept = getDeptDetails(emp);
    if (ownerDeptInfo.id && empDept.id) {
      return ownerDeptInfo.id.toString() === empDept.id.toString();
    }
    if (ownerDeptInfo.name && empDept.name) {
      return ownerDeptInfo.name.toLowerCase().trim() === empDept.name.toLowerCase().trim();
    }
    return false;
  };

  const reportingManagersList = directReportingManager
    ? [directReportingManager]
    : employees
        .filter((emp) => {
          if (!emp || isCurrentOwnerOrUser(emp) || isVPOrManagementOrWebAdmin(emp)) return false;
          if (!isSameDepartmentAsOwner(emp)) return false;
          const empId = String(emp._id || emp.id || '').trim();
          const roleLower = String(emp.role || '').toLowerCase().trim();
          const desigLower = String(emp.designation || '').toLowerCase();
          return (
            referencedManagerIds.has(empId) ||
            ['team_lead', 'tl', 'teamlead', 'lead', 'manager', 'reporting_manager'].includes(roleLower) ||
            desigLower.includes('team lead') ||
            desigLower.includes('manager')
          );
        })
        .sort((a, b) =>
          String(a.fullName || a.name || '').localeCompare(String(b.fullName || b.name || ''), undefined, {
            sensitivity: 'base',
          })
        );

  const availableManagementApprovers = reportingManagersList.filter((emp) => {
    if (!mgmtSearch.trim()) return true;
    const q = mgmtSearch.toLowerCase().trim();
    const name = (emp.fullName || emp.name || '').toLowerCase();
    const empId = (emp.employeeId || emp.employeeIdCode || '').toLowerCase();
    const dept = getEmpDeptName(emp).toLowerCase();
    const email = (emp.email || '').toLowerCase();
    return name.includes(q) || empId.includes(q) || dept.includes(q) || email.includes(q);
  });

  const selectedTargetEmpObj = employees.find((e) => e && (e._id || e.id) === targetUserId);
  const selectedMgmtEmpObj =
    employees.find((e) => e && (e._id || e.id) === managementApproverId) ||
    reportingManagersList[0] ||
    null;

  return (
    <FormScreenShell>
      <MaterialHeader
        title="Transfer Material"
        subtitle={`Barcode: ${barcodeStr || (bc && bc.barcode) || 'N/A'}`}
        navigation={navigation}
        rightElement={
          <FormHeaderBadge
            label={((bc && bc.status) || 'ACTIVE').toString().toUpperCase()}
            tone="green"
          />
        }
      />

      <ScrollView
        contentContainerStyle={formStyles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Compact Material Context Card */}
        <FormContextCard
          title={getMaterialName()}
          badge={((bc && bc.status) || 'Active').toString().toUpperCase()}
          badgeTone="green"
          accentColor={FORM_UI.primary}
        >
          <Text style={formStyles.contextMetaText}>
            Serial: <Text style={formStyles.contextMetaBold}>{barcodeStr || (bc && bc.barcode) || 'N/A'}</Text>
            {'  •  '}
            Owner: <Text style={formStyles.contextMetaBold}>{currentOwnerName}</Text> ({currentOwnerDept})
          </Text>
        </FormContextCard>

        {/* Section 01: Receiver & Department Routing */}
        <FormSectionCard step="01" title="Receiver & Department Routing">
          <FormField label="Select Receiver" required hint="Searchable list" last={!isCrossDept}>
            <TouchableOpacity
              style={formStyles.selectBtn}
              onPress={() => {
                setTargetSearch('');
                setTargetDropdownOpen(true);
              }}
              activeOpacity={0.8}
            >
              <User size={17} color={FORM_UI.primary} />
              <Text
                style={selectedTargetEmpObj ? formStyles.selectText : formStyles.selectPlaceholder}
                numberOfLines={1}
              >
                {selectedTargetEmpObj
                  ? `${selectedTargetEmpObj.fullName || selectedTargetEmpObj.name} (${getEmpDeptName(selectedTargetEmpObj)})`
                  : 'Select Receiver...'}
              </Text>
              <ChevronDown size={17} color="#64748b" />
            </TouchableOpacity>
          </FormField>

          {/* Compulsory Reporting Manager Approval Section (Shown automatically for Cross-Department) */}
          {isCrossDept && (
            <View style={{ marginTop: 2 }}>
              <View style={[formStyles.noticeAmber, { marginBottom: 12 }]}>
                <ShieldCheck size={17} color="#b45309" style={{ marginTop: 1 }} />
                <Text style={formStyles.noticeAmberText}>
                  <Text style={{ fontWeight: '800' }}>Cross-Department Transfer Detected: </Text>
                  Receiver belongs to a different department. Reporting Manager approval is required before handover.
                </Text>
              </View>

              <FormField label="Reporting Manager" required hint="Cross-dept only" last>
                <View style={[formStyles.selectBtn, { backgroundColor: '#f8fafc' }]}>
                  <ShieldCheck size={17} color={FORM_UI.primary} />
                  <Text
                    style={selectedMgmtEmpObj ? formStyles.selectText : formStyles.selectPlaceholder}
                    numberOfLines={1}
                  >
                    {selectedMgmtEmpObj
                      ? (selectedMgmtEmpObj.fullName || selectedMgmtEmpObj.name)
                      : 'No Reporting Manager Assigned'}
                  </Text>
                </View>
              </FormField>
            </View>
          )}
        </FormSectionCard>

        {/* Section 02: Condition & Handover Notes */}
        <FormSectionCard step="02" title="Condition & Handover Notes">
          <FormField label="Material Condition" required>
            <TouchableOpacity
              style={formStyles.selectBtn}
              onPress={() => setConditionDropdownOpen(true)}
              activeOpacity={0.8}
            >
              <View
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 5,
                  backgroundColor: selectedConditionObj ? selectedConditionObj.color : '#94a3b8',
                }}
              />
              <Text
                style={selectedConditionObj ? formStyles.selectText : formStyles.selectPlaceholder}
                numberOfLines={1}
              >
                {selectedConditionObj ? selectedConditionObj.label : 'Select Material Condition...'}
              </Text>
              <ChevronDown size={17} color="#64748b" />
            </TouchableOpacity>
          </FormField>

          {materialCondition === 'other' && (
            <FormField label="Specify Condition" required>
              <TextInput
                style={formStyles.input}
                placeholder="Type material condition..."
                placeholderTextColor="#94a3b8"
                value={customCondition}
                onChangeText={setCustomCondition}
              />
            </FormField>
          )}

          <FormField label="Remarks / Reason" required last>
            <TextInput
              style={formStyles.textArea}
              multiline
              numberOfLines={3}
              placeholder="e.g., Handing over unit for calibration testing..."
              placeholderTextColor="#94a3b8"
              value={remarks}
              onChangeText={setRemarks}
            />
          </FormField>
        </FormSectionCard>

        {/* Section 03: Live Geo-Photos & Documents */}
        <FormSectionCard
          step="03"
          title="Live Geo-Photos & Documents"
          rightAction={
            capturedPhotos.length > 0 ? (
              <FormHeaderBadge label={`${capturedPhotos.length} Photo${capturedPhotos.length > 1 ? 's' : ''}`} tone="blue" />
            ) : null
          }
        >
          <FormField label="Live Photos with GPS Metadata" required>
            <View style={formStyles.photoStrip}>
              {capturedPhotos.map((url, idx) => (
                <View key={idx} style={formStyles.photoThumbWrap}>
                  <TouchableOpacity
                    activeOpacity={0.85}
                    onPress={() => setZoomPhoto({ uri: url, title: `Transfer Photo #${idx + 1}` })}
                    style={{ width: '100%', height: '100%' }}
                  >
                    <Image source={{ uri: url }} style={formStyles.photoThumb} />
                  </TouchableOpacity>
                  {photoMeta ? (
                    <View style={formStyles.gpsBadge}>
                      <Text style={formStyles.gpsBadgeText} numberOfLines={1}>
                        GPS OK
                      </Text>
                    </View>
                  ) : null}
                  <TouchableOpacity
                    style={formStyles.photoRemoveBtn}
                    onPress={() => handleRemovePhoto(idx)}
                  >
                    <X size={12} color="#ffffff" />
                  </TouchableOpacity>
                </View>
              ))}

              <TouchableOpacity
                style={formStyles.addPhotoTile}
                onPress={() => setCameraModalVisible(true)}
                activeOpacity={0.8}
              >
                <Camera size={20} color={FORM_UI.primary} />
                <Text style={formStyles.addPhotoText}>+ Photo</Text>
              </TouchableOpacity>
            </View>
          </FormField>

          <FormField label="Attach Documents" hint="Optional" last>
            <View style={formStyles.docBtnRow}>
              <TouchableOpacity
                style={[formStyles.docBtn, uploadingDoc && { opacity: 0.6 }]}
                onPress={pickDocumentFromDevice}
                disabled={uploadingDoc}
              >
                {uploadingDoc ? (
                  <ActivityIndicator size="small" color={FORM_UI.primary} />
                ) : (
                  <Paperclip size={15} color={FORM_UI.primary} />
                )}
                <Text style={formStyles.docBtnText}>{uploadingDoc ? 'Uploading...' : 'Attach Doc'}</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[formStyles.docBtn, uploadingDoc && { opacity: 0.6 }]}
                onPress={capturePhotoWithCamera}
                disabled={uploadingDoc}
              >
                <Camera size={15} color={FORM_UI.primary} />
                <Text style={formStyles.docBtnText}>Take Photo</Text>
              </TouchableOpacity>
            </View>

            {transferDocuments.map((doc, dIdx) => {
              const isPdf = doc.type === 'pdf' || (doc.name && doc.name.endsWith('.pdf'));
              const isWord = doc.type === 'word' || (doc.name && (doc.name.endsWith('.doc') || doc.name.endsWith('.docx')));
              const isImg = doc.type === 'image' || (doc.url && (doc.url.startsWith('data:image') || doc.url.startsWith('http') || doc.url.startsWith('file')));

              return (
                <View key={dIdx} style={formStyles.docItemRow}>
                  {isImg && doc.url ? (
                    <TouchableOpacity
                      activeOpacity={0.85}
                      onPress={() => setZoomPhoto({ uri: doc.url, title: doc.name || `Attachment #${dIdx + 1}` })}
                    >
                      <Image source={{ uri: doc.url }} style={{ width: 34, height: 34, borderRadius: 6 }} />
                    </TouchableOpacity>
                  ) : (
                    <View style={[styles.docTypeBadge, isPdf ? { backgroundColor: '#fee2e2' } : { backgroundColor: '#e0e7ff' }]}>
                      <FileText size={15} color={isPdf ? '#dc2626' : '#4338ca'} />
                    </View>
                  )}
                  <TouchableOpacity
                    style={{ flex: 1 }}
                    activeOpacity={isImg && doc.url ? 0.75 : 1}
                    onPress={() => {
                      if (isImg && doc.url) setZoomPhoto({ uri: doc.url, title: doc.name || `Attachment #${dIdx + 1}` });
                    }}
                  >
                    <Text style={formStyles.docItemName} numberOfLines={1}>
                      {doc.name || `Attachment #${dIdx + 1}`}
                    </Text>
                    <Text style={{ fontSize: 10.5, color: '#64748b' }}>
                      {doc.mime || (isPdf ? 'PDF Document' : isWord ? 'Word Document' : 'Document Image')}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => handleRemoveDocument(dIdx)} style={{ padding: 6 }}>
                    <Trash2 size={15} color="#dc2626" />
                  </TouchableOpacity>
                </View>
              );
            })}
          </FormField>
        </FormSectionCard>

        {/* Error Banner */}
        {error ? (
          <View style={[formStyles.noticeRed, { marginBottom: 14 }]}>
            <AlertCircle size={16} color="#dc2626" />
            <Text style={formStyles.noticeRedText}>{error}</Text>
          </View>
        ) : null}
      </ScrollView>

      {/* Sticky Footer */}
      <FormStickyFooter
        onCancel={() => navigation.goBack()}
        cancelLabel="Cancel"
        onSubmit={handleSubmitTransfer}
        submitLabel="Send Transfer Request"
        submitIcon={<Send size={16} color="#ffffff" />}
        submitTone="primary"
        submitting={submitting}
        submitDisabled={submitting || isSubmitted}
      />

      {/* Select Material Condition Bottom-Sheet Modal */}
      <Modal
        visible={conditionDropdownOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setConditionDropdownOpen(false)}
      >
        <View style={formStyles.modalOverlay}>
          <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={() => setConditionDropdownOpen(false)} />
          <View style={formStyles.modalSheet}>
            <View style={formStyles.modalHeader}>
              <Text style={formStyles.modalTitle}>Select Material Condition</Text>
              <TouchableOpacity onPress={() => setConditionDropdownOpen(false)} style={{ padding: 4 }}>
                <X size={20} color="#64748b" />
              </TouchableOpacity>
            </View>
            <ScrollView keyboardShouldPersistTaps="handled">
              {MATERIAL_CONDITION_OPTIONS.map((opt) => {
                const isSel = materialCondition === opt.value;
                return (
                  <TouchableOpacity
                    key={opt.value}
                    style={[formStyles.modalOption, isSel && formStyles.modalOptionActive]}
                    onPress={() => {
                      setMaterialCondition(opt.value);
                      if (opt.value !== 'other') setCustomCondition('');
                      setConditionDropdownOpen(false);
                    }}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
                      <View
                        style={{
                          width: 10,
                          height: 10,
                          borderRadius: 5,
                          backgroundColor: opt.color,
                        }}
                      />
                      <Text style={formStyles.modalOptionTitle}>{opt.label}</Text>
                    </View>
                    {isSel ? <Check size={18} color={FORM_UI.primary} /> : null}
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Select Receiver Bottom-Sheet Modal */}
      <Modal
        visible={targetDropdownOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setTargetDropdownOpen(false)}
      >
        <View style={formStyles.modalOverlay}>
          <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={() => setTargetDropdownOpen(false)} />
          <View style={formStyles.modalSheet}>
            <View style={formStyles.modalHeader}>
              <Text style={formStyles.modalTitle}>Select Receiver</Text>
              <TouchableOpacity onPress={() => setTargetDropdownOpen(false)} style={{ padding: 4 }}>
                <X size={20} color="#64748b" />
              </TouchableOpacity>
            </View>
            <View style={formStyles.modalSearchRow}>
              <Search size={16} color="#94a3b8" />
              <TextInput
                style={formStyles.modalSearchInput}
                placeholder="Search receiver by name, ID, dept..."
                placeholderTextColor="#94a3b8"
                value={targetSearch}
                onChangeText={setTargetSearch}
                autoCapitalize="none"
              />
              {targetSearch.length > 0 && (
                <TouchableOpacity onPress={() => setTargetSearch('')}>
                  <X size={16} color="#94a3b8" />
                </TouchableOpacity>
              )}
            </View>
            <ScrollView keyboardShouldPersistTaps="handled">
              {availableTargetEmployees.length === 0 ? (
                <Text style={styles.emptyDropdownText}>No matching employees found</Text>
              ) : (
                availableTargetEmployees.map((emp) => {
                  const empId = emp._id || emp.id;
                  const empName = emp.fullName || emp.name;
                  const deptName = getEmpDeptName(emp);
                  const isSel = String(targetUserId) === String(empId);
                  return (
                    <TouchableOpacity
                      key={empId}
                      style={[formStyles.modalOption, isSel && formStyles.modalOptionActive]}
                      onPress={() => handleSelectTargetUser(empId)}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={formStyles.modalOptionTitle}>{empName}</Text>
                        <Text style={formStyles.modalOptionSub}>{deptName}</Text>
                      </View>
                      {isSel ? <Check size={18} color={FORM_UI.primary} /> : null}
                    </TouchableOpacity>
                  );
                })
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Select Reporting Manager Bottom-Sheet Modal */}
      <Modal
        visible={mgmtDropdownOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setMgmtDropdownOpen(false)}
      >
        <View style={formStyles.modalOverlay}>
          <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={() => setMgmtDropdownOpen(false)} />
          <View style={formStyles.modalSheet}>
            <View style={formStyles.modalHeader}>
              <Text style={formStyles.modalTitle}>Select Reporting Manager</Text>
              <TouchableOpacity onPress={() => setMgmtDropdownOpen(false)} style={{ padding: 4 }}>
                <X size={20} color="#64748b" />
              </TouchableOpacity>
            </View>
            <View style={formStyles.modalSearchRow}>
              <Search size={16} color="#94a3b8" />
              <TextInput
                style={formStyles.modalSearchInput}
                placeholder="Search reporting manager..."
                placeholderTextColor="#94a3b8"
                value={mgmtSearch}
                onChangeText={setMgmtSearch}
                autoCapitalize="none"
              />
              {mgmtSearch.length > 0 && (
                <TouchableOpacity onPress={() => setMgmtSearch('')}>
                  <X size={16} color="#94a3b8" />
                </TouchableOpacity>
              )}
            </View>
            <ScrollView keyboardShouldPersistTaps="handled">
              {availableManagementApprovers.length === 0 ? (
                <Text style={styles.emptyDropdownText}>No reporting managers found</Text>
              ) : (
                availableManagementApprovers.map((emp) => {
                  const empId = emp._id || emp.id;
                  const empName = emp.fullName || emp.name;
                  const deptName = getEmpDeptName(emp);
                  const isSel = String(managementApproverId) === String(empId);
                  return (
                    <TouchableOpacity
                      key={empId}
                      style={[formStyles.modalOption, isSel && formStyles.modalOptionActive]}
                      onPress={() => {
                        setManagementApproverId(empId);
                        setMgmtDropdownOpen(false);
                      }}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={formStyles.modalOptionTitle}>{empName}</Text>
                        {deptName !== 'No Dept' ? (
                          <Text style={formStyles.modalOptionSub}>{deptName}</Text>
                        ) : null}
                      </View>
                      {isSel ? <Check size={18} color={FORM_UI.primary} /> : null}
                    </TouchableOpacity>
                  );
                })
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* GeoCamera Checkpoint Modal */}
      <GeoCameraModal
        visible={cameraModalVisible}
        onClose={() => setCameraModalVisible(false)}
        onCaptureSuccess={handleGeoCaptured}
        title="Custody Hand-off Checkpoint"
      />

      <MaterialImageZoomModal
        visible={Boolean(zoomPhoto?.uri)}
        uri={zoomPhoto?.uri}
        title={zoomPhoto?.title || 'Photo Preview'}
        onClose={() => setZoomPhoto(null)}
      />
    </FormScreenShell>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#f8fafc',
  },
  scrollContent: {
    padding: 16,
  },
  infoCard: {
    backgroundColor: '#f1f5f9',
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    marginBottom: 16,
  },
  infoCol: {
    marginBottom: 10,
  },
  infoLabelText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#64748b',
    letterSpacing: 0.5,
  },
  infoValueMain: {
    fontSize: 15,
    fontWeight: '800',
    color: '#0f172a',
    marginTop: 2,
  },
  infoGridRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderTopColor: '#cbd5e1',
    paddingTop: 8,
  },
  infoGridCol: {
    flex: 1,
  },
  infoValueText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#1e293b',
    marginTop: 2,
  },
  formContainer: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 12,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '800',
    color: '#475569',
    marginTop: 4,
    marginBottom: 4,
  },
  dropdownBtn: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  dropdownBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#0f172a',
  },
  dropdownMenu: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    marginTop: 4,
    overflow: 'hidden',
  },
  searchBoxContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f1f5f9',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    gap: 8,
  },
  searchTextInput: {
    flex: 1,
    fontSize: 12,
    color: '#0f172a',
    padding: 0,
  },
  emptyDropdownText: {
    padding: 14,
    fontSize: 12,
    color: '#94a3b8',
    textAlign: 'center',
    fontStyle: 'italic',
  },
  dropdownItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
    gap: 8,
  },
  dropdownItemText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#1e293b',
  },
  deptBadge: {
    fontSize: 11,
    color: '#64748b',
    fontWeight: '500',
  },
  crossDeptNoticeCard: {
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    borderRadius: 12,
    padding: 12,
    marginVertical: 4,
  },
  noticeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  noticeTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: '#1e40af',
  },
  noticeSubText: {
    fontSize: 11,
    color: '#3b82f6',
    marginTop: 2,
  },
  textArea: {
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 13,
    color: '#0f172a',
    textAlignVertical: 'top',
  },
  photosGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginVertical: 4,
  },
  photoThumbWrapper: {
    position: 'relative',
    width: 70,
    height: 70,
    borderRadius: 8,
    overflow: 'visible',
  },
  photoThumb: {
    width: 70,
    height: 70,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  removePhotoBtn: {
    position: 'absolute',
    top: -6,
    right: -6,
    backgroundColor: '#ef4444',
    borderRadius: 10,
    width: 20,
    height: 20,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#ffffff',
  },
  geoCamBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    borderStyle: 'dashed',
    borderRadius: 10,
    paddingVertical: 12,
    gap: 8,
  },
  geoCamBtnSuccess: {
    backgroundColor: '#16a34a',
    borderColor: '#16a34a',
    borderStyle: 'solid',
  },
  geoCamBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#2563eb',
  },
  geoCamBtnTextSuccess: {
    color: '#ffffff',
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fca5a5',
    borderRadius: 8,
    padding: 10,
    gap: 8,
  },
  errorText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#dc2626',
    flex: 1,
  },
  submitBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#2563eb',
    borderRadius: 10,
    paddingVertical: 14,
    gap: 8,
    marginTop: 10,
  },
  submitBtnText: {
    fontSize: 15,
    fontWeight: '800',
    color: '#ffffff',
  },
  conditionRow: {
    flexDirection: 'row',
    gap: 6,
  },
  conditionBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    backgroundColor: '#f1f5f9',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  conditionGood: {
    backgroundColor: '#16a34a',
    borderColor: '#15803d',
  },
  conditionDamaged: {
    backgroundColor: '#d97706',
    borderColor: '#b45309',
  },
  conditionRepair: {
    backgroundColor: '#dc2626',
    borderColor: '#b91c1c',
  },
  conditionBtnText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
  },
  conditionBtnTextActive: {
    color: '#ffffff',
    fontWeight: '800',
  },
  docItemCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 8,
    padding: 8,
    marginBottom: 4,
  },
  docTypeBadge: {
    width: 38,
    height: 38,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addDocBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    borderRadius: 8,
    paddingVertical: 10,
    gap: 6,
  },
  addDocBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#2563eb',
  },
});

export default TransferMaterialScreen;
