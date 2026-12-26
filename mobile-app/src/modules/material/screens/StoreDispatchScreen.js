import AsyncStorage from '@react-native-async-storage/async-storage';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import {
  Calendar,
  Camera,
  ChevronDown,
  Clock,
  FileText,
  Package,
  QrCode,
  ShieldCheck,
  Trash2,
  Truck,
  Upload,
  User,
  X
} from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import materialApi from '../api/materialApi';
import BarcodeScannerModal from '../components/BarcodeScannerModal';
import GeoCameraModal from '../components/GeoCameraModal';
import MaterialHeader from '../components/MaterialHeader';
import MaterialImageZoomModal from '../components/MaterialImageZoomModal';
import { formatIndianDate, formatIndianDateTime } from '../utils/dateFormat';
import { filterEligibleHandlers, extractUsersArray } from '../utils/handlerFilter';
import { uploadGeoTaggedPhoto } from '../utils/materialGeoPhoto';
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

const StoreDispatchScreen = ({ route, navigation }) => {
  const { id } = route.params || {};
  const [currentUser, setCurrentUser] = useState(null);
  const [zoomPhoto, setZoomPhoto] = useState(null);
  const [txn, setTxn] = useState(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const [storeTask, setStoreTask] = useState(null);
  const [escalateVisible, setEscalateVisible] = useState(false);
  const [escalateEmployeeId, setEscalateEmployeeId] = useState('');

  // Form Fields matching StoreDispatchPage.jsx
  const [receiverId, setReceiverId] = useState('');
  const [expectedReturnDate, setExpectedReturnDate] = useState('');
  const [dispatchMethod, setDispatchMethod] = useState('handler'); // 'handler' | 'direct'
  const [handlerId, setHandlerId] = useState('');
  const [otherHandlerName, setOtherHandlerName] = useState('');
  const [wfContext, setWfContext] = useState(null);
  const [remarks, setRemarks] = useState('');

  // Dropdown Lists
  const [employees, setEmployees] = useState([]);
  const [handlers, setHandlers] = useState([]);

  // Material Rows state (matching transaction materials)
  const [materialRows, setMaterialRows] = useState([]);
  // Available barcodes mapping by material name: { [materialName]: [barcodeString1, barcodeString2] }
  const [rowBarcodesMap, setRowBarcodesMap] = useState({});

  // Document / Gate Pass photos & attachments state
  const [docPhotos, setDocPhotos] = useState([]);
  const [isSubmitted, setIsSubmitted] = useState(false);

  // Error mappings: `${matIndex}-${bcIndex}` -> error string
  const [barcodeErrors, setBarcodeErrors] = useState({});

  // Modals & Camera Trigger States
  const [activeScanner, setActiveScanner] = useState(null); // { matIndex, bcIndex } or null
  const [scannerVisible, setScannerVisible] = useState(false);
  const [openMaterialGeoIndex, setOpenMaterialGeoIndex] = useState(null); // index or null
  const [openDocGeoCamera, setOpenDocGeoCamera] = useState(false);
  const [empModalVisible, setEmpModalVisible] = useState(false);
  const [empSearchQuery, setEmpSearchQuery] = useState('');
  const [handlerModalVisible, setHandlerModalVisible] = useState(false);
  const [handlerSearchQuery, setHandlerSearchQuery] = useState('');
  const [storeTeamLead, setStoreTeamLead] = useState(null);
  const docFileInputRef = useRef(null);

  useEffect(() => {
    loadData();
  }, [id]);

  const loadData = async () => {
    try {
      setLoading(true);

      const userStr = await AsyncStorage.getItem('user');
      let parsedCurrentUser = null;
      if (userStr) {
        parsedCurrentUser = JSON.parse(userStr);
        setCurrentUser(parsedCurrentUser);
      }

      // Load employees list
      const empRes = await materialApi.getUsers();
      const empList = extractUsersArray(empRes);
      setEmployees(empList);

      let resolvedStoreTl = null;
      try {
        const storeEmployeesRes = await materialApi.getStoreEmployees();
        resolvedStoreTl = storeEmployeesRes?.data?.teamLead || storeEmployeesRes?.teamLead || null;
        if (resolvedStoreTl) {
          setStoreTeamLead(resolvedStoreTl);
        }
      } catch (e) { }

      // Fetch transaction details
      const txRes = await materialApi.getTransactionById(id);
      const txData = txRes && (txRes.data || txRes.transaction || txRes);

      if (!txData) {
        Alert.alert('Error', 'Transaction not found.');
        return;
      }

      if (['dispatched', 'in_transit', 'active', 'closed', 'completed'].includes(String(txData.status || '').toLowerCase())) {
        Alert.alert(
          'Already Dispatched',
          `Transaction #${txData.transactionId || id} has already been dispatched (${String(txData.status).toUpperCase()}). It cannot be reopened or resubmitted.`,
          [{ text: 'OK', onPress: () => navigation.replace('MaterialDetailScreen', { id }) }]
        );
        return;
      }

      setTxn(txData);

      // Fetch StoreTask if exists
      try {
        const taskRes = await materialApi.getStoreTaskByTransaction(id);
        if (taskRes && taskRes.data) {
          setStoreTask(taskRes.data);
        }
      } catch (err) {
        console.warn('StoreTask fetch warning:', err.message);
      }

      // Fetch Workflow Engine context for active step feature flags
      try {
        const wfRes = await materialApi.getWorkflowContext(id);
        if (wfRes && wfRes.context) {
          setWfContext(wfRes.context);
          if (wfRes.context.uiPermissions?.showAssignHandler === false || wfRes.context.dispatchMethod === 'DIRECT') {
            setDispatchMethod('direct');
          }
        }
      } catch (wfErr) {
        console.warn('Workflow context fetch warning:', wfErr.message);
      }

      // Shared handler filter (excludes Store TL, Web Admins, BOD, requester, and current user)
      const requesterId = String((txData.requester && (txData.requester._id || txData.requester.id || txData.requester)) || '');
      const handlerList = filterEligibleHandlers(empList, {
        currentUser: parsedCurrentUser,
        requester: txData.requester,
        storeTeamLead: resolvedStoreTl,
      });
      setHandlers(handlerList);

      // Default receiver to requester
      setReceiverId(requesterId);

      // Set default handler if available
      if (handlerList.length > 0) {
        setHandlerId(handlerList[0]._id || handlerList[0].id);
      }

      // Expected return date calculation (no timezone shift)
      const dateVal = txData.dueDate || txData.expectedReturnDate;
      if (dateVal) {
        try {
          const rawDateStr = String(dateVal).split('T')[0];
          setExpectedReturnDate(rawDateStr);
        } catch (e) {
          console.warn('Error formatting date:', dateVal);
        }
      }

      // Load Tally Inventory for price & unit matching
      let tallyInventory = [];
      try {
        const tallyRes = await materialApi.getTallyInventory();
        tallyInventory = (tallyRes && tallyRes.materials) || [];
      } catch (tErr) {
        console.warn('Error fetching Tally inventory:', tErr);
      }

      // Map transaction materials to form rows
      const rows = (txData.materials || []).map((m) => {
        const matchedTally = tallyInventory.find(
          (item) => (item.name || '').toLowerCase() === (m.name || m.materialName || '').toLowerCase()
        );
        const qty = Number(m.quantity || m.qty) || 1;
        const bcInputs = Array(qty).fill('');

        return {
          name: m.name || m.materialName || '',
          quantity: qty,
          unit: (matchedTally && matchedTally.unit) || m.unit || 'pcs',
          description: m.description || '',
          price: (matchedTally && matchedTally.price) || m.price || 10,
          units: Array.isArray(m.units) ? m.units : [],
          barcodes: bcInputs,
          photos: [],
          isPreExisting: true,
        };
      });

      setMaterialRows(rows);
    } catch (err) {
      console.warn('Error fetching store dispatch data:', err);
      Alert.alert('Error', 'Failed to load transaction data.');
    } finally {
      setLoading(false);
    }
  };

  // Helper to format date string without timezone shift (Indian DD-MMM-YYYY)
  const formatDisplayDate = (dateStr) => {
    if (!dateStr) return 'N/A';
    return formatIndianDate(dateStr, String(dateStr));
  };

  // Fetch available store barcodes for each material in rows matching StoreDispatchPage.jsx
  const materialNamesKey = materialRows.map((r) => r.name).filter(Boolean).join(',');

  useEffect(() => {
    const fetchAvailableBarcodes = async () => {
      const uniqueNames = [...new Set(materialRows.map((r) => r.name).filter(Boolean))];
      for (const name of uniqueNames) {
        try {
          const res = await materialApi.getStoreAvailableBarcodes(name);
          const bcList = (res && (res.barcodes || res.data)) || [];
          setRowBarcodesMap((prev) => ({
            ...prev,
            [name]: bcList.map((b) => (typeof b === 'string' ? b : b.barcode)),
          }));
        } catch (err) {
          console.warn(`Failed fetching store barcodes for "${name}":`, err);
        }
      }
    };

    if (materialRows.length > 0) {
      fetchAvailableBarcodes();
    }
  }, [materialNamesKey]);

  // Live Barcode Validation (numeric-only serial enforcement and duplicate check)
  const validateBarcode = (matIndex, bcIndex, value) => {
    const key = `${matIndex}-${bcIndex}`;
    let error = '';
    const clean = value.trim();
    if (clean && !/^\d+$/.test(clean)) {
      error = 'Barcode must be numeric only';
    } else if (clean) {
      // Duplicate check across every row of this transaction
      outer: for (let m = 0; m < materialRows.length; m++) {
        for (let b = 0; b < materialRows[m].barcodes.length; b++) {
          if (!(m === matIndex && b === bcIndex) && materialRows[m].barcodes[b].trim() === clean) {
            error = 'Duplicate barcode within dispatch';
            break outer;
          }
        }
      }
    }
    setBarcodeErrors((prev) => {
      const next = { ...prev };
      if (error) {
        next[key] = error;
      } else {
        delete next[key];
      }
      return next;
    });
  };

  const handleBarcodeChange = (matIndex, bcIndex, value) => {
    const updated = [...materialRows];
    updated[matIndex].barcodes[bcIndex] = value;
    setMaterialRows(updated);
    validateBarcode(matIndex, bcIndex, value);
  };

  const handleScanBarcodeSuccess = (code) => {
    if (activeScanner) {
      const { matIndex, bcIndex } = activeScanner;
      handleBarcodeChange(matIndex, bcIndex, code);
      setActiveScanner(null);
      setScannerVisible(false);
    }
  };

  const handleQuantityChange = (index, value) => {
    const qty = parseInt(value, 10) || 1;
    const updated = [...materialRows];
    updated[index].quantity = qty;

    const currentBc = updated[index].barcodes;
    if (currentBc.length < qty) {
      const diff = qty - currentBc.length;
      updated[index].barcodes = [...currentBc, ...Array(diff).fill('')];
    } else if (currentBc.length > qty) {
      updated[index].barcodes = currentBc.slice(0, qty);
    }
    setMaterialRows(updated);
  };

  const handlePriceChange = (index, value) => {
    const updated = [...materialRows];
    updated[index].price = parseFloat(value) || 0;
    setMaterialRows(updated);
  };

  // Material GeoPhoto Confirmation Callback
  const handleConfirmMaterialGeoPhoto = (geoData) => {
    if (openMaterialGeoIndex !== null) {
      const updated = [...materialRows];
      const gpsObj = geoData.gps || {};
      const newPhoto = {
        url: geoData.photoUrl || geoData.url,
        capturedAt: new Date().toISOString(),
        metadata: {
          lat: gpsObj.latitude || gpsObj.lat || (Array.isArray(geoData.coordinates) ? geoData.coordinates[1] : null),
          lng: gpsObj.longitude || gpsObj.lng || (Array.isArray(geoData.coordinates) ? geoData.coordinates[0] : null),
          accuracy: gpsObj.accuracy || 10,
          address: gpsObj.address || 'MIDC Store',
          capturedAt: new Date().toISOString(),
          device: (geoData.metadata && geoData.metadata.device) || 'Mobile App',
          employeeName: (geoData.metadata && geoData.metadata.employeeName) || '',
        },
      };
      updated[openMaterialGeoIndex].photos = [
        ...(updated[openMaterialGeoIndex].photos || []),
        newPhoto,
      ];
      setMaterialRows(updated);
      setOpenMaterialGeoIndex(null);
    }
  };

  // Document File Select Handler for Web
  const handleDocFileSelect = async (e) => {
    const file = e.target && e.target.files && e.target.files[0];
    if (file) {
      const fileName = file.name || `Document_${Date.now()}`;
      const isPdf = fileName.toLowerCase().endsWith('.pdf');
      const isWord = fileName.toLowerCase().endsWith('.doc') || fileName.toLowerCase().endsWith('.docx');
      const type = isPdf ? 'pdf' : isWord ? 'word' : 'image';

      const reader = new FileReader();
      reader.onload = async (event) => {
        const dataUrl = event.target.result;
        let finalUrl = dataUrl;
        if (type === 'image') {
          try {
            const b64 = String(dataUrl).replace(/^data:image\/\w+;base64,/, '');
            const upRes = await uploadGeoTaggedPhoto({ base64: b64, name: fileName, type: file.type || 'image/jpeg' });
            if (upRes && upRes.url) {
              finalUrl = upRes.url;
            }
          } catch (err) {
            console.warn('Doc upload notice:', err.message);
          }
        }
        setDocPhotos((prev) => [
          ...prev,
          {
            url: finalUrl,
            name: fileName,
            type,
            mime: file.type || (isPdf ? 'application/pdf' : isWord ? 'application/msword' : 'image/jpeg'),
            uploadedAt: new Date().toISOString(),
          },
        ]);
      };
      reader.readAsDataURL(file);
      e.target.value = '';
    }
  };

  // Document Attachment Handler (PDF, Word, Images)
  const handlePickDocument = async () => {
    if (Platform.OS === 'web') {
      if (docFileInputRef.current) {
        docFileInputRef.current.click();
      }
    } else {
      Alert.alert(
        'Attach Document',
        'Choose document source:',
        [
          {
            text: 'PDF / Document',
            onPress: async () => {
              try {
                const docRes = await DocumentPicker.getDocumentAsync({
                  type: ['application/pdf', 'image/*', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
                  copyToCacheDirectory: true,
                });
                if (!docRes.canceled && docRes.assets && docRes.assets.length > 0) {
                  const asset = docRes.assets[0];
                  let docUrl = asset.uri;
                  const docName = asset.name || `Document_${Date.now()}`;
                  const docMime = asset.mimeType || 'application/pdf';
                  const isImageDoc = docMime.startsWith('image/');
                  try {
                    if (isImageDoc) {
                      const upRes = await uploadGeoTaggedPhoto({
                        uri: asset.uri,
                        name: docName,
                        type: docMime,
                      });
                      if (upRes && upRes.url) docUrl = upRes.url;
                    } else {
                      const formData = new FormData();
                      formData.append('file', { uri: asset.uri, name: docName, type: docMime });
                      const upRes = await materialApi.uploadFile(formData);
                      if (upRes && (upRes.url || upRes.secure_url)) {
                        docUrl = upRes.url || upRes.secure_url;
                      }
                    }
                  } catch (_) { }
                  setDocPhotos((prev) => [
                    ...prev,
                    {
                      url: docUrl,
                      name: docName,
                      type: isImageDoc ? 'image' : 'document',
                      mime: docMime,
                      uploadedAt: new Date().toISOString(),
                    },
                  ]);
                }
              } catch (err) {
                console.warn('Document picker notice:', err);
              }
            },
          },
          {
            text: 'Gallery Photo',
            onPress: async () => {
              try {
                const res = await ImagePicker.launchImageLibraryAsync({
                  mediaTypes: ['images'],
                  allowsEditing: false,
                  quality: 0.8,
                  base64: true,
                });
                if (!res.canceled && res.assets && res.assets.length > 0) {
                  const asset = res.assets[0];
                  let docUrl = asset.uri;
                  if (asset.base64) {
                    try {
                      const upRes = await uploadGeoTaggedPhoto({
                        uri: asset.uri,
                        base64: asset.base64,
                        name: `Document_${Date.now()}.jpg`,
                        type: asset.mimeType || 'image/jpeg',
                      });
                      if (upRes && upRes.url) docUrl = upRes.url;
                    } catch (_) { }
                  }
                  setDocPhotos((prev) => [
                    ...prev,
                    {
                      url: docUrl,
                      name: `Document_${Date.now()}.jpg`,
                      type: 'image',
                      mime: 'image/jpeg',
                      uploadedAt: new Date().toISOString(),
                    },
                  ]);
                }
              } catch (err) {
                console.warn('Document picker notice:', err);
              }
            },
          },
          {
            text: 'Gate Pass Camera',
            onPress: () => setOpenDocGeoCamera(true),
          },
          ...(Platform.OS === 'ios' ? [{ text: 'Cancel', style: 'cancel' }] : []),
        ],
        { cancelable: true }
      );
    }
  };

  // Document GeoPhoto Confirmation Callback
  const handleConfirmDocGeoPhoto = (geoData) => {
    const gpsObj = geoData.gps || {};
    const newDocPhoto = {
      url: geoData.photoUrl || geoData.url,
      name: `GatePass_${Date.now()}.jpg`,
      type: 'image',
      mime: 'image/jpeg',
      uploadedAt: new Date().toISOString(),
      metadata: {
        lat: gpsObj.latitude || gpsObj.lat || (Array.isArray(geoData.coordinates) ? geoData.coordinates[1] : null),
        lng: gpsObj.longitude || gpsObj.lng || (Array.isArray(geoData.coordinates) ? geoData.coordinates[0] : null),
        accuracy: gpsObj.accuracy || 10,
        address: gpsObj.address || 'MIDC Store Gate',
        capturedAt: new Date().toISOString(),
        device: (geoData.metadata && geoData.metadata.device) || 'Mobile App',
        employeeName: (geoData.metadata && geoData.metadata.employeeName) || '',
      },
    };
    setDocPhotos([...docPhotos, newDocPhoto]);
    setOpenDocGeoCamera(false);
  };

  const handleRemoveDocPhoto = (index) => {
    setDocPhotos(docPhotos.filter((_, idx) => idx !== index));
  };

  // Grand Total Calculation
  const getGrandTotal = () => {
    return materialRows.reduce((sum, row) => sum + row.price * row.quantity, 0);
  };

  // Dispatch Submit Handler matching StoreDispatchPage.jsx
  const handleSubmitDispatch = async () => {
    if (submitting || isSubmitted) return;
    if (!receiverId) {
      Alert.alert('Validation Error', 'Receiver Employee is required.');
      return;
    }
    if (!expectedReturnDate) {
      Alert.alert('Validation Error', 'Expected Return Date is compulsory.');
      return;
    }
    if (dispatchMethod === 'handler' && !handlerId) {
      Alert.alert('Validation Error', 'Sourcing handler assignment is required.');
      return;
    }
    if (dispatchMethod === 'handler' && handlerId === 'OTHER' && !otherHandlerName.trim()) {
      Alert.alert('Validation Error', 'Please enter the external handler name.');
      return;
    }

    // Material validation checks matching web StoreDispatchPage.jsx
    const seenBarcodes = new Set();
    for (let i = 0; i < materialRows.length; i++) {
      const row = materialRows[i];
      if (!row.name.trim()) {
        Alert.alert('Validation Error', `Please specify a name for material row #${i + 1}.`);
        return;
      }
      for (let bIdx = 0; bIdx < row.barcodes.length; bIdx++) {
        const bcVal = (row.barcodes[bIdx] || '').trim();
        if (!bcVal) {
          Alert.alert('Validation Error', `Please enter all barcode numbers for material "${row.name}".`);
          return;
        }
        if (!/^\d+$/.test(bcVal)) {
          Alert.alert('Validation Error', `Barcode "${bcVal}" in "${row.name}" must be numeric only. Alphabetic prefixes are not allowed.`);
          return;
        }
        if (seenBarcodes.has(bcVal)) {
          Alert.alert('Validation Error', `Duplicate barcode "${bcVal}" found within this dispatch.`);
          return;
        }
        seenBarcodes.add(bcVal);
      }
      // Geo-tagged verification photo is compulsory per material row
      if (!row.photos || row.photos.length === 0) {
        Alert.alert('Validation Error', `A geo-tagged verification photo for material "${row.name}" is compulsory before dispatch.`);
        return;
      }
    }

    if (!remarks || !remarks.trim()) {
      Alert.alert('Validation Error', 'Store Dispatch Remarks is required before dispatch.');
      return;
    }

    try {
      setSubmitting(true);
      const collectedMaterialPhotos = materialRows.flatMap((row) => row.photos || []);
      const payload = {
        receiver: receiverId,
        documentType: 'RDC',
        expectedReturnDate,
        priority: 'medium',
        dispatchMethod,
        handlerId: dispatchMethod === 'handler' ? (typeof handlerId === 'object' ? (handlerId?._id || handlerId?.id) : handlerId) : undefined,
        otherHandlerName: (dispatchMethod === 'handler' && handlerId === 'OTHER') ? otherHandlerName.trim() : undefined,
        remarks: remarks.trim(),
        materials: materialRows.map((row) => ({
          name: row.name,
          quantity: Number(row.quantity) || 1,
          unit: row.unit,
          description: row.description,
          price: Number(row.price) || 0,
          units: Array.isArray(row.units) ? row.units : [],
          barcodes: row.barcodes.map((bc) => String(bc).trim()),
          photos: row.photos,
        })),
        photos: collectedMaterialPhotos,
      };

      let currentTaskId = storeTask?._id;

      if (!currentTaskId) {
        // If the store employee bypassed the escalate modal, they don't have a StoreTask yet.
        // We must implicitly escalate to themselves to create the task, so it can go to the Team Lead for Final Checklist.
        const currentUserIdStr = String(currentUser?._id || currentUser?.id || currentUser?.user?._id || currentUser?.user?.id || '');
        const escalateRes = await materialApi.escalateStoreTask({
          transactionId: id || txn._id,
          taskType: 'DISPATCH',
          assignedTo: currentUserIdStr
        });

        if (escalateRes && escalateRes.data && escalateRes.data._id) {
          currentTaskId = escalateRes.data._id;
        }
      }

      if (currentTaskId) {
        // New Store Task flow: Submit for Check by Team Lead
        const res = await materialApi.submitStoreTask(currentTaskId, { checklistData: payload });
        if (res && res.success !== false) {
          setIsSubmitted(true);
          const currentUserIdStr = String(currentUser?._id || currentUser?.id || currentUser?.user?._id || currentUser?.user?.id || '');
          const txnStoreIdStr = String(txn?.store?._id || txn?.store?.id || txn?.store || '');
          const uRole = String(currentUser?.role || currentUser?.user?.role || '').toLowerCase().trim();
          const uRoleNorm = uRole.replace(/[-_ ]/g, '');
          const uRoleCode = String(currentUser?.roleCode || currentUser?.user?.roleCode || '').toUpperCase().trim();
          const isStoreTLUser = (currentUserIdStr && txnStoreIdStr && currentUserIdStr === txnStoreIdStr) ||
            (storeTeamLead && String(storeTeamLead._id || storeTeamLead.id || '') === currentUserIdStr) ||
            ['store_team_lead', 'tcsa1', 'super_admin', 'superadmin', 'company_admin', 'admin', 'store_admin', 'team_lead'].includes(uRole) ||
            ['storeteamlead', 'superadmin', 'companyadmin', 'admin', 'storeadmin', 'teamlead'].includes(uRoleNorm) ||
            ['TCSA1', 'TCCA1', 'SUPER_ADMIN', 'COMPANY_ADMIN', 'ADMIN', 'STORE_ADMIN', 'TCSTR1'].includes(uRoleCode) ||
            uRole.includes('team_lead') ||
            uRole.includes('admin') ||
            currentUser?.isSuperAdmin === true ||
            currentUser?.isAdmin === true;
          const isTeamLead = Boolean(route.params?.fromProcessMyself || route.params?.isStoreTeamLead || isStoreTLUser);

          if (isTeamLead) {
            navigation.replace('FinalChecklistScreen', {
              transactionId: id || txn._id,
              id: id || txn._id,
              storeTaskId: currentTaskId,
              taskId: currentTaskId,
              taskType: 'DISPATCH'
            });
            return;
          }

          Alert.alert('Success', 'Dispatch details submitted for final check by Store Team Lead.', [
            { text: 'OK', onPress: () => navigation.replace('MaterialDetailScreen', { id: id || txn._id }) }
          ]);
        } else {
          Alert.alert('Error', res?.message || 'Failed to submit task for check.');
        }
      } else {
        Alert.alert('Error', 'Failed to initialize store task for checklist submission.');
      }
    } catch (err) {
      console.warn('Dispatch submission error:', err);
      Alert.alert('Dispatch Error', (err.response && err.response.data && err.response.data.message) || err.message);
    } finally {
      setSubmitting(false);
    }
  };

  if (loading || !txn) {
    return (
      <SafeAreaView style={styles.container}>
        <MaterialHeader title="Store Dispatch" navigation={navigation} />
        <View style={styles.centerContainer}>
          <ActivityIndicator size="large" color="#2563eb" />
        </View>
      </SafeAreaView>
    );
  }

  const selectedReceiverObj = employees.find((e) => (e._id || e.id) === receiverId);

  const currentUserId = String(currentUser?._id || currentUser?.id || currentUser?.user?._id || currentUser?.user?.id || '');
  const txnStoreId = String(typeof txn.store === 'object' ? (txn.store?._id || txn.store?.id || '') : (txn.store || ''));
  const isStoreTL = currentUserId && txnStoreId && currentUserId === txnStoreId;

  // If Store Task is SUBMITTED_FOR_CHECK, show button for TL to do Final Checklist
  if (storeTask && storeTask.status === 'SUBMITTED_FOR_CHECK') {
    return (
      <SafeAreaView style={styles.container}>
        <MaterialHeader title="Pending Check" navigation={navigation} />
        <View style={{ flex: 1, padding: 20, justifyContent: 'center', alignItems: 'center' }}>
          <ShieldCheck size={48} color="#2563eb" style={{ marginBottom: 20 }} />
          <Text style={{ fontSize: 18, fontWeight: '700', color: '#0f172a', marginBottom: 10, textAlign: 'center' }}>
            Dispatch Ready for Final Check
          </Text>
          <Text style={{ fontSize: 14, color: '#64748b', marginBottom: 30, textAlign: 'center' }}>
            The employee has filled the dispatch details and submitted it for your approval.
          </Text>
          {isStoreTL && (
            <TouchableOpacity
              style={[styles.approveBtn, { paddingVertical: 15, paddingHorizontal: 30 }]}
              onPress={() => navigation.navigate('FinalChecklistScreen', { storeTaskId: storeTask._id })}
            >
              <Text style={[styles.btnText, { fontSize: 16 }]}>Perform Final Checklist</Text>
            </TouchableOpacity>
          )}
        </View>
      </SafeAreaView>
    );
  }

  // Otherwise show the form (for Employee processing it or TL processing it)
  const displayReceiverName = selectedReceiverObj
    ? (selectedReceiverObj.name || selectedReceiverObj.fullName)
    : (txn.requester && (txn.requester.name || txn.requester.fullName)) || 'Requester Staff';

  return (
    <FormScreenShell>
      <MaterialHeader
        title="Store Sourcing & Dispatch"
        subtitle={`Voucher #${txn.transactionId || 'RDC-DISPATCH'}`}
        navigation={navigation}
        rightElement={<FormHeaderBadge label="STORE" tone="amber" />}
      />

      <ScrollView
        contentContainerStyle={formStyles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {(storeTask?.sendBackReason || (storeTask?.status === 'ESCALATED' && txn?.storeRemark)) ? (
          <View style={[formStyles.noticeRed, { marginBottom: 14 }]}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 13, fontWeight: '800', color: '#991b1b', marginBottom: 3 }}>
                Sent Back for Corrections by Team Lead
              </Text>
              <Text style={{ fontSize: 12.5, color: '#b91c1c', lineHeight: 18 }}>
                {storeTask?.sendBackReason || txn?.storeRemark}
              </Text>
            </View>
          </View>
        ) : null}

        {/* Compact Receiver & Return Date Context Card */}
        <FormContextCard
          title={`Receiver: ${displayReceiverName}`}
          badge={expectedReturnDate ? `Due: ${formatDisplayDate(expectedReturnDate)}` : 'RDC'}
          badgeTone="blue"
          accentColor={FORM_UI.primary}
        >
          <Text style={formStyles.contextMetaText}>
            Created:{' '}
            <Text style={formStyles.contextMetaBold}>
              {txn.createdAt ? formatIndianDateTime(txn.createdAt, 'N/A') : 'N/A'}
            </Text>
          </Text>
          <Text style={[formStyles.contextMetaText, { marginTop: 3 }]} numberOfLines={2}>
            Purpose: <Text style={formStyles.contextMetaBold}>{txn.description || txn.remarks || 'Material Movement & Dispatch'}</Text>
          </Text>
        </FormContextCard>

        {/* Section 01: Dispatch Method */}
        <FormSectionCard step="01" title="Dispatch Method" required>
          <FormField label="Handover Mode" required last={dispatchMethod !== 'handler'}>
            <View style={formStyles.segmentedTrack}>
              {(wfContext?.uiPermissions?.showAssignHandler !== false && wfContext?.dispatchMethod !== 'DIRECT') && (
                <TouchableOpacity
                  style={[formStyles.segmentedBtn, dispatchMethod === 'handler' && formStyles.segmentedBtnActive]}
                  onPress={() => setDispatchMethod('handler')}
                >
                  <Text
                    style={[
                      formStyles.segmentedText,
                      dispatchMethod === 'handler' && formStyles.segmentedTextActive,
                    ]}
                    numberOfLines={1}
                  >
                    Assign Handler
                  </Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                style={[
                  formStyles.segmentedBtn,
                  dispatchMethod === 'direct' && formStyles.segmentedBtnActive,
                ]}
                onPress={() => setDispatchMethod('direct')}
              >
                <Text
                  style={[
                    formStyles.segmentedText,
                    dispatchMethod === 'direct' && formStyles.segmentedTextActive,
                  ]}
                  numberOfLines={1}
                >
                  Direct to Requester
                </Text>
              </TouchableOpacity>
            </View>
          </FormField>

          {dispatchMethod === 'handler' && (
            <>
              <FormField label="Select Handler" required last={handlerId !== 'OTHER'}>
                <TouchableOpacity
                  style={formStyles.selectBtn}
                  onPress={() => setHandlerModalVisible(true)}
                  activeOpacity={0.8}
                >
                  <User size={17} color={FORM_UI.primary} />
                  <View style={{ flex: 1 }}>
                    <Text
                      style={
                        handlerId === 'OTHER' || handlers.find((u) => (u._id || u.id) === handlerId)
                          ? formStyles.selectText
                          : formStyles.selectPlaceholder
                      }
                      numberOfLines={1}
                    >
                      {handlerId === 'OTHER'
                        ? (otherHandlerName.trim() ? `Other: ${otherHandlerName.trim()}` : 'Other (External Handler)')
                        : (() => {
                            const h = handlers.find((u) => (u._id || u.id) === handlerId);
                            return h ? (h.fullName || h.name) : 'Select Handler...';
                          })()}
                    </Text>
                    {handlerId === 'OTHER' ? (
                      <Text style={{ fontSize: 11, color: '#64748b' }} numberOfLines={1}>
                        External / Non-employee — goes directly to requester
                      </Text>
                    ) : (() => {
                      const h = handlers.find((u) => (u._id || u.id) === handlerId);
                      return h ? (
                        <Text style={{ fontSize: 11, color: '#64748b' }} numberOfLines={1}>
                          {h.department?.name || h.designation || 'Staff Member'}
                        </Text>
                      ) : null;
                    })()}
                  </View>
                  <ChevronDown size={17} color="#64748b" />
                </TouchableOpacity>
              </FormField>

              {handlerId === 'OTHER' && (
                <FormField label="External Handler Name" required hint="Non-employee name" last>
                  <TextInput
                    style={formStyles.input}
                    value={otherHandlerName}
                    onChangeText={setOtherHandlerName}
                    placeholder="Enter external handler name..."
                    placeholderTextColor="#94a3b8"
                  />
                </FormField>
              )}
            </>
          )}
        </FormSectionCard>

        {/* Section 02: Materials & Barcode Scan */}
        <FormSectionCard
          step="02"
          title="Materials & Barcode Scan"
          required
          rightAction={
            <FormHeaderBadge
              label={`₹${getGrandTotal().toLocaleString('en-IN')}`}
              tone="green"
            />
          }
        >
          {materialRows.map((row, matIdx) => (
            <View
              key={matIdx}
              style={[styles.materialBox, matIdx === materialRows.length - 1 && { marginBottom: 0 }]}
            >
              <View style={styles.materialBoxHeader}>
                <View style={styles.matTitleRow}>
                  <Package size={15} color={FORM_UI.primary} />
                  <Text style={styles.matNameText} numberOfLines={2}>
                    {row.name || `Material Item #${matIdx + 1}`}
                  </Text>
                </View>
                <FormHeaderBadge
                  label={`${row.quantity} ${row.unit || 'Nos'} · ₹${row.price}`}
                  tone="slate"
                />
              </View>

              {/* Barcode Inputs matching Quantity (Live Scan Only) */}
              <Text style={styles.subLabel}>
                Barcode Numbers ({row.barcodes.length}) — Scan Required *
              </Text>
              {row.barcodes.map((bcVal, bcIdx) => {
                const errorKey = `${matIdx}-${bcIdx}`;
                const errText = barcodeErrors[errorKey];
                const unitMeta = Array.isArray(row.units) ? row.units[bcIdx] : null;
                const unitCust = String(unitMeta?.customerName || '').trim();
                const unitPrinterParts = [
                  unitMeta?.printerInfo?.printerType || unitMeta?.printerType || '',
                  (unitMeta?.printerInfo?.serialNumber || unitMeta?.serialNumber) ? `SN: ${unitMeta?.printerInfo?.serialNumber || unitMeta?.serialNumber}` : '',
                  (unitMeta?.printerInfo?.barcode || unitMeta?.barcode) ? `BC: ${unitMeta?.printerInfo?.barcode || unitMeta?.barcode}` : '',
                ].filter(Boolean);

                return (
                  <View key={bcIdx} style={styles.barcodeInputWrapper}>
                    {(unitCust || unitPrinterParts.length > 0) ? (
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 4 }}>
                        {unitCust ? (
                          <Text style={{ fontSize: 10.5, fontWeight: '700', color: '#4338ca', backgroundColor: '#eef2ff', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5 }}>
                            Unit #{bcIdx + 1} Customer: {unitCust}
                          </Text>
                        ) : null}
                        {unitPrinterParts.length > 0 ? (
                          <Text style={{ fontSize: 10.5, fontWeight: '600', color: '#475569', backgroundColor: '#f1f5f9', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5 }}>
                            {unitPrinterParts.join(' • ')}
                          </Text>
                        ) : null}
                      </View>
                    ) : null}
                    <TouchableOpacity
                      activeOpacity={0.75}
                      style={[
                        styles.barcodeInputRow,
                        errText && styles.borderError,
                        bcVal ? { backgroundColor: '#f0fdf4', borderColor: '#86efac' } : { backgroundColor: '#ffffff' }
                      ]}
                      onPress={() => {
                        setActiveScanner({ matIndex: matIdx, bcIndex: bcIdx });
                        setScannerVisible(true);
                      }}
                    >
                      <QrCode size={17} color={bcVal ? '#16a34a' : '#64748b'} />
                      <View style={{ flex: 1, paddingHorizontal: 10, justifyContent: 'center' }}>
                        {bcVal ? (
                          <Text style={{ fontSize: 13.5, fontWeight: '700', color: '#15803d' }}>
                            {bcVal}
                          </Text>
                        ) : (
                          <Text style={{ fontSize: 12.5, color: '#94a3b8' }}>
                            Tap to scan barcode #{bcIdx + 1}...
                          </Text>
                        )}
                      </View>
                      <View style={[styles.scanIconButton, bcVal && { backgroundColor: '#dcfce7' }]}>
                        <Camera size={15} color={bcVal ? '#16a34a' : FORM_UI.primary} />
                      </View>
                    </TouchableOpacity>
                    {errText ? <Text style={styles.errorText}>{errText}</Text> : null}
                  </View>
                );
              })}

              {/* GeoPhoto Verification for Material (Required) */}
              <View style={styles.photoContainer}>
                <Text style={styles.subLabel}>
                  Material Photos (Required) <Text style={{ color: '#dc2626' }}>*</Text>
                </Text>
                <View style={formStyles.photoStrip}>
                  {(row.photos || []).map((p, pIdx) => (
                    <View key={pIdx} style={formStyles.photoThumbWrap}>
                      <TouchableOpacity
                        activeOpacity={0.85}
                        style={{ width: '100%', height: '100%' }}
                        onPress={() => setZoomPhoto({ uri: p.url, title: `${row.materialName || row.name || 'Material'} Photo #${pIdx + 1}` })}
                      >
                        <Image source={{ uri: p.url }} style={formStyles.photoThumb} />
                      </TouchableOpacity>
                      <View style={formStyles.gpsBadge} pointerEvents="none">
                        <Text style={formStyles.gpsBadgeText}>GPS OK</Text>
                      </View>
                      <TouchableOpacity
                        style={formStyles.photoRemoveBtn}
                        onPress={() => {
                          const updated = [...materialRows];
                          updated[matIdx].photos = updated[matIdx].photos.filter((_, idx) => idx !== pIdx);
                          setMaterialRows(updated);
                        }}
                      >
                        <X size={12} color="#ffffff" />
                      </TouchableOpacity>
                    </View>
                  ))}
                  <TouchableOpacity
                    style={formStyles.addPhotoTile}
                    onPress={() => setOpenMaterialGeoIndex(matIdx)}
                    activeOpacity={0.8}
                  >
                    <Camera size={20} color={FORM_UI.primary} />
                    <Text style={formStyles.addPhotoText}>+ Photo</Text>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          ))}
        </FormSectionCard>

        {/* Section 03: Dispatch Remarks & Summary */}
        <FormSectionCard step="03" title="Dispatch Remarks & Summary">
          <FormField label="Store Dispatch Remarks" required>
            <TextInput
              style={formStyles.textArea}
              multiline
              numberOfLines={3}
              value={remarks}
              onChangeText={setRemarks}
              placeholder="Enter store dispatch notes or gate pass remarks..."
              placeholderTextColor="#94a3b8"
            />
          </FormField>

          <View style={styles.totalRow}>
            <Text style={styles.totalLabel}>Total Voucher Estimate</Text>
            <Text style={styles.totalVal}>₹{getGrandTotal().toLocaleString('en-IN')}</Text>
          </View>
        </FormSectionCard>
      </ScrollView>

      {/* Sticky Footer */}
      <FormStickyFooter
        onCancel={() => navigation.goBack()}
        cancelLabel="Cancel"
        onSubmit={handleSubmitDispatch}
        submitLabel="Confirm Store Dispatch"
        submitIcon={<ShieldCheck size={16} color="#ffffff" />}
        submitTone="primary"
        submitting={submitting}
        submitDisabled={submitting || isSubmitted}
      />

      {/* Barcode Scanner Modal */}
      <BarcodeScannerModal
        visible={scannerVisible}
        onClose={() => setScannerVisible(false)}
        onScanSuccess={handleScanBarcodeSuccess}
        title="Scan Material Barcode"
      />

      {/* Material GeoCamera Modal */}
      <GeoCameraModal
        visible={openMaterialGeoIndex !== null}
        onClose={() => setOpenMaterialGeoIndex(null)}
        onConfirm={handleConfirmMaterialGeoPhoto}
        onCaptureSuccess={handleConfirmMaterialGeoPhoto}
      />

      <MaterialImageZoomModal
        visible={Boolean(zoomPhoto?.uri)}
        uri={zoomPhoto?.uri}
        title={zoomPhoto?.title || 'Photo Preview'}
        onClose={() => setZoomPhoto(null)}
      />

      {/* Employee Receiver Selection Modal */}
      <Modal visible={empModalVisible} animationType="slide" transparent={false}>
        <SafeAreaView style={{ flex: 1, backgroundColor: '#ffffff' }}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>Select Receiver</Text>
            <TouchableOpacity onPress={() => setEmpModalVisible(false)}>
              <X size={20} color="#0f172a" />
            </TouchableOpacity>
          </View>
          <TextInput
            style={styles.searchBar}
            value={empSearchQuery}
            onChangeText={setEmpSearchQuery}
            placeholder="Search employee by name or ID..."
            placeholderTextColor="#94a3b8"
          />
          <ScrollView contentContainerStyle={{ padding: 16 }}>
            {employees
              .filter((e) => {
                if (!empSearchQuery.trim()) return true;
                const q = empSearchQuery.toLowerCase();
                return (
                  (e.fullName || '').toLowerCase().includes(q) ||
                  (e.employeeId || '').toLowerCase().includes(q)
                );
              })
              .map((emp) => {
                const eid = emp._id || emp.id;
                return (
                  <TouchableOpacity
                    key={eid}
                    style={styles.empRow}
                    onPress={() => {
                      setReceiverId(eid);
                      setEmpModalVisible(false);
                    }}
                  >
                    <User size={18} color="#2563eb" />
                    <View style={{ flex: 1, marginLeft: 10 }}>
                      <Text style={styles.empName}>{emp.fullName || emp.name}</Text>
                      {Boolean(emp.department?.name || emp.designation) && (
                        <Text style={styles.empSub}>{emp.department?.name || emp.designation}</Text>
                      )}
                    </View>
                    {receiverId === eid && <ShieldCheck size={18} color="#16a34a" />}
                  </TouchableOpacity>
                );
              })}
          </ScrollView>
        </SafeAreaView>
      </Modal>

      {/* Sourcing Handler Selection Modal */}
      <Modal visible={handlerModalVisible} animationType="slide" transparent={false}>
        <SafeAreaView style={{ flex: 1, backgroundColor: '#ffffff' }}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>Select Handler</Text>
            <TouchableOpacity onPress={() => setHandlerModalVisible(false)}>
              <X size={20} color="#0f172a" />
            </TouchableOpacity>
          </View>
          <TextInput
            style={styles.searchBar}
            value={handlerSearchQuery}
            onChangeText={setHandlerSearchQuery}
            placeholder="Search handler by name, ID or department..."
            placeholderTextColor="#94a3b8"
          />
          <ScrollView contentContainerStyle={{ padding: 16 }}>
            {(!handlerSearchQuery.trim() || 'other external non-employee'.includes(handlerSearchQuery.trim().toLowerCase())) && (
              <TouchableOpacity
                style={styles.empRow}
                onPress={() => {
                  setHandlerId('OTHER');
                  setHandlerModalVisible(false);
                }}
              >
                <User size={18} color="#d97706" />
                <View style={{ flex: 1, marginLeft: 10 }}>
                  <Text style={styles.empName}>Other (External Handler)</Text>
                  <Text style={styles.empSub}>Type handler name — sent directly to requester</Text>
                </View>
                {handlerId === 'OTHER' && <ShieldCheck size={18} color="#16a34a" />}
              </TouchableOpacity>
            )}
            {handlers
              .filter((h) => {
                if (!handlerSearchQuery.trim()) return true;
                const q = handlerSearchQuery.toLowerCase();
                return (
                  (h.fullName || h.name || '').toLowerCase().includes(q) ||
                  (h.employeeId || '').toLowerCase().includes(q) ||
                  (h.department?.name || h.designation || '').toLowerCase().includes(q)
                );
              })
              .map((h) => {
                const hid = h._id || h.id;
                const isSelected = handlerId === hid;
                return (
                  <TouchableOpacity
                    key={hid}
                    style={styles.empRow}
                    onPress={() => {
                      setHandlerId(hid);
                      setOtherHandlerName('');
                      setHandlerModalVisible(false);
                    }}
                  >
                    <User size={18} color="#2563eb" />
                    <View style={{ flex: 1, marginLeft: 10 }}>
                      <Text style={styles.empName}>{h.fullName || h.name}</Text>
                      <Text style={styles.empSub}>
                        {h.department?.name || h.designation || 'Logistics'}
                      </Text>
                    </View>
                    {isSelected && <ShieldCheck size={18} color="#16a34a" />}
                  </TouchableOpacity>
                );
              })}
          </ScrollView>
        </SafeAreaView>
      </Modal>
    </FormScreenShell>
  );
};

const styles = StyleSheet.create({
  approveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#16a34a',
    borderRadius: 12,
    gap: 8,
  },
  btnText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#ffffff',
  },
  container: {
    flex: 1,
    backgroundColor: '#f8fafc',
  },
  centerContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  scrollContent: {
    padding: 14,
    gap: 12,
  },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 10,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: '#1e293b',
    letterSpacing: 0.5,
  },
  fieldLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#64748b',
    marginTop: 4,
  },
  subLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
    marginTop: 6,
    marginBottom: 4,
  },
  selectBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    padding: 12,
    gap: 10,
  },
  selectBoxText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    color: '#0f172a',
  },
  inputIconRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 10,
  },
  iconInput: {
    flex: 1,
    height: 42,
    fontSize: 13,
    color: '#0f172a',
    marginLeft: 8,
  },
  segmentedRow: {
    flexDirection: 'row',
    gap: 8,
  },
  segmentBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    backgroundColor: '#f1f5f9',
    borderRadius: 8,
    gap: 6,
  },
  segmentBtnActive: {
    backgroundColor: '#2563eb',
  },
  segmentText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#475569',
  },
  segmentTextActive: {
    color: '#ffffff',
    fontWeight: '700',
  },
  chipScroll: {
    flexDirection: 'row',
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 20,
    backgroundColor: '#f1f5f9',
    marginRight: 8,
    gap: 6,
  },
  chipActive: {
    backgroundColor: '#2563eb',
  },
  chipText: {
    fontSize: 12,
    color: '#475569',
    fontWeight: '600',
  },
  chipTextActive: {
    color: '#ffffff',
    fontWeight: '700',
  },
  addMaterialBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    backgroundColor: '#eff6ff',
    borderRadius: 6,
  },
  addMaterialBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#2563eb',
  },
  materialBox: {
    backgroundColor: '#f8fafc',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: 12,
    gap: 8,
  },
  materialBoxHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  matTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  matNameText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0f172a',
  },
  textInput: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 6,
    paddingHorizontal: 10,
    height: 38,
    fontSize: 12,
    color: '#0f172a',
  },
  rowGrid: {
    flexDirection: 'row',
    gap: 8,
  },
  gridCol: {
    flex: 1,
  },
  barcodeInputWrapper: {
    marginBottom: 4,
  },
  barcodeInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 6,
    paddingHorizontal: 8,
  },
  borderError: {
    borderColor: '#dc2626',
    backgroundColor: '#fef2f2',
  },
  barcodeInput: {
    flex: 1,
    height: 38,
    fontSize: 12,
    color: '#0f172a',
    marginLeft: 6,
  },
  scanIconButton: {
    padding: 6,
  },
  errorText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#dc2626',
    marginTop: 2,
  },
  photoContainer: {
    marginTop: 4,
  },
  photoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 6,
  },
  photoThumb: {
    width: 50,
    height: 50,
    borderRadius: 6,
  },
  addPhotoBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    borderRadius: 6,
    paddingHorizontal: 10,
    height: 50,
  },
  addPhotoBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#2563eb',
  },
  removePhotoBadge: {
    position: 'absolute',
    top: -4,
    right: -4,
    backgroundColor: '#dc2626',
    borderRadius: 10,
    width: 18,
    height: 18,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 10,
  },
  metaBannerBox: {
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    borderRadius: 8,
    padding: 10,
    marginBottom: 4,
  },
  metaBannerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  metaBannerLabel: {
    fontSize: 11,
    fontWeight: '800',
    color: '#1e40af',
  },
  metaBannerVal: {
    fontSize: 11,
    fontWeight: '700',
    color: '#1d4ed8',
  },
  metaBannerValSmall: {
    fontSize: 11,
    color: '#334155',
    flex: 1,
  },
  docItemCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 8,
    padding: 8,
    marginBottom: 6,
  },
  docTypeBadge: {
    width: 38,
    height: 38,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  attachBtn: {
    flex: 1,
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
  attachBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#2563eb',
  },
  docPhotoWrapper: {
    position: 'relative',
  },
  photoThumbLarge: {
    width: 70,
    height: 70,
    borderRadius: 8,
  },
  removeDocPhotoBtn: {
    position: 'absolute',
    top: -4,
    right: -4,
    backgroundColor: '#dc2626',
    borderRadius: 10,
    padding: 2,
  },
  addDocPhotoBox: {
    width: 120,
    height: 70,
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 4,
  },
  addDocPhotoText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#2563eb',
    textAlign: 'center',
  },
  textArea: {
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    padding: 10,
    fontSize: 12,
    color: '#0f172a',
    textAlignVertical: 'top',
  },
  totalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 6,
  },
  totalLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#64748b',
  },
  totalVal: {
    fontSize: 15,
    fontWeight: '800',
    color: '#16a34a',
  },
  submitButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#2563eb',
    paddingVertical: 14,
    borderRadius: 10,
    gap: 8,
    marginTop: 6,
  },
  submitButtonText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#ffffff',
    letterSpacing: 0.5,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  modalTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0f172a',
  },
  searchBar: {
    backgroundColor: '#f1f5f9',
    paddingHorizontal: 14,
    height: 42,
    marginHorizontal: 16,
    marginTop: 10,
    borderRadius: 8,
    fontSize: 13,
    color: '#0f172a',
  },
  empRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  empName: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0f172a',
  },
  empSub: {
    fontSize: 11,
    color: '#64748b',
  },
  handlerSelectBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#ffffff',
    borderWidth: 1.5,
    borderColor: '#2563eb',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 6,
  },
  handlerChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f1f5f9',
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 12,
    marginRight: 8,
    gap: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  handlerChipActive: {
    backgroundColor: '#2563eb',
    borderColor: '#2563eb',
  },
  chipTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: '#0f172a',
  },
  chipTitleActive: {
    color: '#ffffff',
  },
  chipSub: {
    fontSize: 10,
    color: '#64748b',
  },
  chipSubActive: {
    color: '#bfdbfe',
  },
});

export default StoreDispatchScreen;
