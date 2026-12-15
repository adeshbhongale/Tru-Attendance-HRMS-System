import { AnimatePresence, motion } from 'framer-motion';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  Building2,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  Download,
  Edit2,
  FileSpreadsheet,
  FileText,
  Layers,
  Loader2,
  MapPin,
  Save,
  Search,
  Trash2,
  Upload,
  Users,
  X
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import api from '../api/axios';
import TallyVendorSyncBox from '../components/TallyVendorSyncBox';

const Vendors = () => {
  const [vendors, setVendors] = useState([]);
  const [allMaterials, setAllMaterials] = useState([]);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [showExportDropdown, setShowExportDropdown] = useState(false);
  const exportDropdownRef = useRef(null);

  // Server-side pagination & stats state
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [totalFiltered, setTotalFiltered] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [stats, setStats] = useState({ totalVendors: 0, totalMaterials: 0, uniqueLocations: 0 });
  const [reloadToken, setReloadToken] = useState(0);
  const itemsPerPage = 10;
  const pageCacheRef = useRef(new Map());
  const cacheVersionRef = useRef(0);
  const prefetchingRef = useRef(new Set());
  const viewReqIdRef = useRef(0);
  const editReqIdRef = useRef(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Enterprise View Vendor Details Modal State
  const [viewVendor, setViewVendor] = useState(null);
  const [viewTab, setViewTab] = useState('basic'); // basic, address, contacts, financialBank, documents, products

  // Form Modal (Create / Edit)
  const [showModal, setShowModal] = useState(false);
  const [editingVendor, setEditingVendor] = useState(null);
  const [formTab, setFormTab] = useState('basic'); // basic, address, contacts, financialBank, documents, products
  const [saving, setSaving] = useState(false);
  const [uploadingDoc, setUploadingDoc] = useState({});
  const [deleteConfirm, setDeleteConfirm] = useState({ show: false, id: null });

  // Form State
  const [formData, setFormData] = useState({
    vendorName: '',
    vendorCode: '',
    industry: '',
    deliveryPeriod: 0,
    description: '',
    dateOfIncorporation: '',

    registeredOffice: {
      addressLine1: '',
      addressLine2: '',
      area: '',
      city: '',
      district: '',
      state: '',
      country: 'India',
      pincode: ''
    },

    primaryContact: {
      contactPerson: '',
      designation: '',
      mobileNumber: '',
      email: ''
    },

    departmentContacts: {
      purchase: { name: '', designation: '', mobile: '', email: '' },
      accounts: { name: '', designation: '', mobile: '', email: '' }
    },

    financialInfo: {
      panNumber: '',
      gstNumber: '',
      dateOfIncorporation: '',
      msmeNumber: '',
      msmeCategory: 'small'
    },

    bankDetails: {
      bankName: '',
      accountNumber: '',
      ifscCode: '',
      branchName: '',
      accountType: 'Current',
      bankAddress: ''
    },

    documents: [
      { docType: 'GST Certificate', docName: '', fileUrl: '', issueDate: '', expiryDate: '', version: '1.0' },
      { docType: 'PAN Card', docName: '', fileUrl: '', issueDate: '', expiryDate: '', version: '1.0' },
      { docType: 'MSME Document', docName: '', fileUrl: '', issueDate: '', expiryDate: '', version: '1.0' }
    ],

    materialsSupplied: [],
    products: [],
    isActive: true
  });

  // Debounce search query before querying server
  useEffect(() => {
    const trimmed = searchQuery.trim();
    const timer = setTimeout(() => {
      const cached = pageCacheRef.current.get(`${trimmed}|1`);
      if (cached) {
        setVendors(cached.data);
        setTotalFiltered(cached.total);
        setTotalPages(cached.totalPages);
        setLoading(false);
      }
      setDebouncedSearch(trimmed);
    }, 220);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Quietly prefetch next page into cache so clicking Next renders in 0ms
  const prefetchPage = useCallback((pageNum, searchStr) => {
    const key = `${searchStr}|${pageNum}`;
    const version = cacheVersionRef.current;
    if (pageCacheRef.current.has(key) || prefetchingRef.current.has(key)) return;
    prefetchingRef.current.add(key);
    const params = new URLSearchParams({
      view: 'slim',
      page: String(pageNum),
      limit: String(itemsPerPage),
    });
    if (searchStr) params.set('search', searchStr);
    api
      .get(`/vendors?${params.toString()}`)
      .then((res) => {
        if (version !== cacheVersionRef.current) return;
        const list = Array.isArray(res.data?.data) ? res.data.data : [];
        const total = Number(res.data?.total ?? list.length);
        const pages = Number(res.data?.totalPages ?? (Math.ceil(total / itemsPerPage) || 1));
        pageCacheRef.current.set(key, { data: list, total, totalPages: pages });
      })
      .catch(() => {})
      .finally(() => {
        prefetchingRef.current.delete(key);
      });
  }, [itemsPerPage]);

  // Force refresh (after create / edit / delete / Tally sync)
  const fetchVendors = useCallback(() => {
    cacheVersionRef.current += 1;
    pageCacheRef.current.clear();
    setLoading(true);
    setReloadToken((t) => t + 1);
  }, []);

  // Fast server-side paginated load (only 10 slim rows per page + instant prefetch of next page)
  useEffect(() => {
    let active = true;
    const cacheKey = `${debouncedSearch}|${currentPage}`;
    const cached = pageCacheRef.current.get(cacheKey);

    if (cached) {
      if (currentPage < cached.totalPages) {
        prefetchPage(currentPage + 1, debouncedSearch);
      }
      return;
    }

    const loadPage = async () => {
      try {
        const params = new URLSearchParams({
          view: 'slim',
          page: String(currentPage),
          limit: String(itemsPerPage),
          includeStats: '1',
        });
        if (debouncedSearch) params.set('search', debouncedSearch);

        const res = await api.get(`/vendors?${params.toString()}`);
        if (!active) return;

        const list = Array.isArray(res.data?.data) ? res.data.data : [];
        const total = Number(res.data?.total ?? list.length);
        const pages = Number(res.data?.totalPages ?? (Math.ceil(total / itemsPerPage) || 1));

        // If last item(s) on final page were deleted, snap back cleanly to the new last page
        if (list.length === 0 && currentPage > pages) {
          setTotalFiltered(total);
          setTotalPages(pages);
          if (res.data?.stats) setStats(res.data.stats);
          setCurrentPage(pages);
          return;
        }

        pageCacheRef.current.set(cacheKey, { data: list, total, totalPages: pages });
        setVendors(list);
        setTotalFiltered(total);
        setTotalPages(pages);
        if (res.data?.stats) {
          setStats(res.data.stats);
        }

        if (currentPage < pages) {
          prefetchPage(currentPage + 1, debouncedSearch);
        }
      } catch (err) {
        if (!active) return;
        setVendors([]);
        if (err.response?.status && err.response.status >= 500) {
          toast.error(err.response?.data?.message || 'Failed to load vendors list');
        }
      } finally {
        if (active) setLoading(false);
      }
    };

    loadPage();
    return () => {
      active = false;
    };
  }, [currentPage, debouncedSearch, reloadToken, itemsPerPage, prefetchPage]);

  const goToPage = (nextPage) => {
    const clamped = Math.max(1, Math.min(totalPages, nextPage));
    if (clamped === currentPage) return;
    const cacheKey = `${debouncedSearch}|${clamped}`;
    const cached = pageCacheRef.current.get(cacheKey);
    if (cached) {
      setVendors(cached.data);
      setTotalFiltered(cached.total);
      setTotalPages(cached.totalPages);
      setLoading(false);
      setCurrentPage(clamped);
      if (clamped < cached.totalPages) {
        prefetchPage(clamped + 1, debouncedSearch);
      }
    } else {
      setLoading(true);
      setCurrentPage(clamped);
    }
  };

  // Lazy-load materials only when Add/Edit or View Vendor modal is opened
  useEffect(() => {
    if ((!showModal && !viewVendor) || allMaterials.length > 0) return;
    let active = true;
    const loadMaterials = async () => {
      try {
        const res = await api.get('/materials?limit=1000');
        if (!active) return;
        const data = res.data?.data ?? (Array.isArray(res.data) ? res.data : []);
        setAllMaterials(Array.isArray(data) ? data : []);
      } catch {
        if (active) setAllMaterials([]);
      }
    };
    loadMaterials();
    return () => {
      active = false;
    };
  }, [showModal, viewVendor, allMaterials.length]);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (exportDropdownRef.current && !exportDropdownRef.current.contains(e.target)) {
        setShowExportDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const extractSingleContact = (deptData) => {
    if (Array.isArray(deptData) && deptData.length > 0) {
      return {
        name: deptData[0].name || '',
        designation: deptData[0].designation || '',
        mobile: deptData[0].mobile || '',
        email: deptData[0].email || ''
      };
    } else if (deptData && typeof deptData === 'object' && !Array.isArray(deptData)) {
      return {
        name: deptData.name || '',
        designation: deptData.designation || '',
        mobile: deptData.mobile || '',
        email: deptData.email || ''
      };
    }
    return { name: '', designation: '', mobile: '', email: '' };
  };

  // Open View modal immediately with slim row & hydrate full vendor details in background
  const handleViewVendor = async (vendor) => {
    if (!vendor) return;
    setViewVendor(vendor);
    setViewTab('basic');
    if (!vendor._id) return;
    const reqId = ++viewReqIdRef.current;
    try {
      const res = await api.get(`/vendors/${vendor._id}`);
      if (!isMountedRef.current || reqId !== viewReqIdRef.current) return;
      if (res.data?.data) {
        setViewVendor(res.data.data);
      }
    } catch {
      // Keep slim row visible on error
    }
  };

  // Open Add/Edit Modal (fetches full vendor document so no ERP-only fields are ever lost)
  const handleOpenModal = async (vendor = null, e = null) => {
    if (e) e.stopPropagation();
    const reqId = ++editReqIdRef.current;
    setFormTab('basic');
    if (vendor) {
      let fullVendor = vendor;
      if (vendor._id) {
        try {
          const res = await api.get(`/vendors/${vendor._id}`);
          if (res.data?.data) fullVendor = res.data.data;
        } catch {
          // fallback to existing row
        }
      }
      if (!isMountedRef.current || reqId !== editReqIdRef.current) return;
      setEditingVendor(fullVendor);
      setFormData({
        vendorName: fullVendor.vendorName || fullVendor.companyName || '',
        vendorCode: fullVendor.vendorCode || '',
        industry: fullVendor.industry || '',
        deliveryPeriod: fullVendor.deliveryPeriod || fullVendor.creditPeriod || 0,
        description: fullVendor.description || fullVendor.remarks || fullVendor.notes || '',
        dateOfIncorporation: fullVendor.dateOfIncorporation ? fullVendor.dateOfIncorporation.split('T')[0] : (fullVendor.financialInfo?.dateOfIncorporation ? fullVendor.financialInfo.dateOfIncorporation.split('T')[0] : ''),

        registeredOffice: {
          addressLine1: fullVendor.registeredOffice?.addressLine1 || (typeof fullVendor.address === 'string' ? fullVendor.address : ''),
          addressLine2: fullVendor.registeredOffice?.addressLine2 || '',
          area: fullVendor.registeredOffice?.area || '',
          city: fullVendor.registeredOffice?.city || '',
          district: fullVendor.registeredOffice?.district || '',
          state: fullVendor.registeredOffice?.state || '',
          country: fullVendor.registeredOffice?.country || 'India',
          pincode: fullVendor.registeredOffice?.pincode || ''
        },

        primaryContact: {
          contactPerson: fullVendor.primaryContact?.contactPerson || fullVendor.contactPerson || '',
          designation: fullVendor.primaryContact?.designation || '',
          mobileNumber: fullVendor.primaryContact?.mobileNumber || fullVendor.mobile || '',
          email: fullVendor.primaryContact?.email || fullVendor.email || ''
        },

        departmentContacts: {
          purchase: extractSingleContact(fullVendor.departmentContacts?.purchase),
          accounts: extractSingleContact(fullVendor.departmentContacts?.accounts)
        },

        financialInfo: {
          panNumber: fullVendor.financialInfo?.panNumber || '',
          gstNumber: fullVendor.financialInfo?.gstNumber || fullVendor.gstin || '',
          dateOfIncorporation: fullVendor.financialInfo?.dateOfIncorporation ? fullVendor.financialInfo.dateOfIncorporation.split('T')[0] : '',
          msmeNumber: fullVendor.financialInfo?.msmeNumber || '',
          msmeCategory: fullVendor.financialInfo?.msmeCategory || 'small'
        },

        bankDetails: {
          bankName: fullVendor.bankDetails?.bankName || '',
          accountNumber: fullVendor.bankDetails?.accountNumber || '',
          ifscCode: fullVendor.bankDetails?.ifscCode || '',
          branchName: fullVendor.bankDetails?.branchName || '',
          accountType: fullVendor.bankDetails?.accountType || 'Current',
          bankAddress: fullVendor.bankDetails?.bankAddress || ''
        },

        documents: (() => {
          const compulsoryDocTypes = ['GST Certificate', 'PAN Card', 'MSME Document'];
          const existingDocs = fullVendor.documents || [];
          return compulsoryDocTypes.map(type => {
            const found = existingDocs.find(d => d.docType === type || (type === 'MSME Document' && (d.docType === 'MSME Certificate' || d.docType === 'MSME Document')));
            return found ? { ...found, docType: type } : { docType: type, docName: '', fileUrl: '', issueDate: '', expiryDate: '', version: '1.0' };
          });
        })(),

        materialsSupplied: Array.isArray(fullVendor.materialsSupplied)
          ? fullVendor.materialsSupplied.map(m => ({
            material: typeof m.material === 'object' ? m.material?._id : (m.material || m._id || m),
            materialName: m.materialName || m.material?.name || '',
            fastestDeliveryPeriod: m.fastestDeliveryPeriod || fullVendor.deliveryPeriod || 0,
            maxStockSupply: m.maxStockSupply || 0
          }))
          : [],
        isActive: fullVendor.isActive ?? true
      });
    } else {
      setEditingVendor(null);
      setFormData({
        vendorName: '',
        vendorCode: '',
        industry: '',
        deliveryPeriod: 0,
        description: '',
        dateOfIncorporation: '',

        registeredOffice: { addressLine1: '', addressLine2: '', area: '', city: '', district: '', state: '', country: 'India', pincode: '' },
        primaryContact: { contactPerson: '', designation: '', mobileNumber: '', email: '' },
        departmentContacts: {
          purchase: { name: '', designation: '', mobile: '', email: '' },
          accounts: { name: '', designation: '', mobile: '', email: '' }
        },
        financialInfo: { panNumber: '', gstNumber: '', dateOfIncorporation: '', msmeNumber: '', msmeCategory: 'small' },
        bankDetails: { bankName: '', accountNumber: '', ifscCode: '', branchName: '', accountType: 'Current', bankAddress: '' },
        documents: [
          { docType: 'GST Certificate', docName: '', fileUrl: '', issueDate: '', expiryDate: '', version: '1.0' },
          { docType: 'PAN Card', docName: '', fileUrl: '', issueDate: '', expiryDate: '', version: '1.0' },
          { docType: 'MSME Document', docName: '', fileUrl: '', issueDate: '', expiryDate: '', version: '1.0' }
        ],
        materialsSupplied: [],
        isActive: true
      });
    }
    setShowModal(true);
  };

  // Section draft save
  const handleSaveSection = (tabName) => {
    if (tabName === 'basic' && !formData.vendorName.trim()) {
      toast.error('Please enter Vendor Name before saving');
      return;
    }
    const labelMap = {
      basic: 'Basic Info',
      address: 'Company Address',
      contacts: 'Contacts (Purchase & Accounts)',
      financialBank: 'Financial & Bank Details',
      documents: 'Document Uploads',
      products: 'Products Offered'
    };
    toast.success(`✓ ${labelMap[tabName] || 'Section'} saved to draft!`);
  };

  // Cloudinary Upload Handler
  const handleDocumentFileUpload = (docIndex, file) => {
    if (!file) return;

    const docType = formData.documents[docIndex]?.docType || 'Document';
    setUploadingDoc(prev => ({ ...prev, [docIndex]: true }));
    const reader = new FileReader();
    reader.onerror = () => {
      toast.error('Failed to read selected document');
      setUploadingDoc(prev => ({ ...prev, [docIndex]: false }));
    };
    reader.onloadend = async () => {
      try {
        const base64Data = reader.result;
        const res = await api.post('/vendors/upload-document', {
          file: base64Data,
          docType
        });

        if (res.data.success && res.data.url) {
          toast.success(`${docType} uploaded!`);
          setFormData(prev => {
            const updatedDocs = [...prev.documents];
            updatedDocs[docIndex] = {
              ...updatedDocs[docIndex],
              docName: file.name,
              fileUrl: res.data.url,
              uploadedOn: new Date().toISOString()
            };
            return { ...prev, documents: updatedDocs };
          });
        }
      } catch {
        toast.error('Document upload failed');
      } finally {
        setUploadingDoc(prev => ({ ...prev, [docIndex]: false }));
      }
    };
    reader.readAsDataURL(file);
  };

  // Form Submit Handler
  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!formData.vendorName.trim()) {
      toast.error('Vendor Name is required');
      return;
    }

    // COMPULSORY DOCUMENT UPLOAD VALIDATION
    const missingDocs = formData.documents.filter(d => !d.fileUrl);
    if (missingDocs.length > 0) {
      toast.error(`Document upload is compulsory! Please upload ${missingDocs.map(d => d.docType).join(', ')}.`);
      setFormTab('documents');
      return;
    }

    try {
      setSaving(true);
      const payload = {
        ...formData,
        financialInfo: {
          ...formData.financialInfo,
          dateOfIncorporation: formData.dateOfIncorporation || formData.financialInfo.dateOfIncorporation
        }
      };

      if (editingVendor) {
        await api.put(`/vendors/${editingVendor._id}`, payload);
        toast.success('Vendor updated successfully');
      } else {
        await api.post('/vendors', payload);
        toast.success('Vendor created successfully');
      }
      setShowModal(false);
      fetchVendors();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to save vendor');
    } finally {
      setSaving(false);
    }
  };

  // Delete Handler
  const handleDelete = async (e = null) => {
    if (e) e.stopPropagation();
    if (!deleteConfirm.id) return;
    try {
      await api.delete(`/vendors/${deleteConfirm.id}`);
      toast.success('Vendor deleted successfully');
      setDeleteConfirm({ show: false, id: null });
      fetchVendors();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to delete vendor');
    }
  };

  const formatBalanceVal = (val) => {
    const n = Number(val);
    if (!Number.isFinite(n) || n === 0) return '0.00';
    return Math.abs(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  };

  const fetchVendorsForExport = async () => {
    const params = new URLSearchParams({ view: 'export', page: '1', limit: '5000' });
    if (searchQuery.trim()) params.set('search', searchQuery.trim());
    const res = await api.get(`/vendors?${params.toString()}`);
    return Array.isArray(res.data?.data) ? res.data.data : [];
  };

  // Export PDF (Tally-synced fields only — exports all matching records)
  const handleExportPDF = async () => {
    try {
      setExporting(true);
      const list = await fetchVendorsForExport();
      if (list.length === 0) {
        toast.error('No vendors to export');
        setShowExportDropdown(false);
        return;
      }
      const doc = new jsPDF('l', 'mm', 'a4');
      doc.setFontSize(16);
      doc.setTextColor(79, 70, 229);
      doc.text('Vendor Master (Tally Directory)', 14, 16);
      doc.setFontSize(9);
      doc.setTextColor(100, 116, 139);
      doc.text(`Generated on: ${new Date().toLocaleString()} • Total Records: ${list.length}`, 14, 22);

      const headers = [[
        'Vendor Name',
        'GSTIN / Reg. Type',
        'PAN',
        'Contact & Phone',
        'Email',
        'Address & State',
        'Pincode',
        'Credit Days',
        'Closing Bal.'
      ]];

      const tableData = list.map((v) => {
        const addr = [v.registeredOffice?.addressLine1, v.registeredOffice?.addressLine2]
          .filter(Boolean)
          .join(', ');
        const stateCountry = [v.registeredOffice?.state, v.registeredOffice?.country]
          .filter(Boolean)
          .join(', ');
        const fullAddr = [addr, stateCountry].filter(Boolean).join(' — ') || v.address || '—';
        const gst = v.financialInfo?.gstNumber || v.gstin || '—';
        const regType = v.tallySync?.gstRegistrationType ? ` (${v.tallySync.gstRegistrationType})` : '';
        const contact = [v.contactPerson || v.primaryContact?.contactPerson, v.phone || v.primaryContact?.mobileNumber || v.mobile]
          .filter(Boolean)
          .join(' / ') || '—';
        return [
          v.vendorName || v.companyName || '—',
          `${gst}${regType}`,
          v.financialInfo?.panNumber || '—',
          contact,
          v.email || v.primaryContact?.email || '—',
          fullAddr,
          v.registeredOffice?.pincode || '—',
          v.creditPeriod ? `${v.creditPeriod}d` : '—',
          formatBalanceVal(v.tallySync?.closingBalance),
        ];
      });

      autoTable(doc, {
        startY: 27,
        head: headers,
        body: tableData,
        theme: 'grid',
        headStyles: { fillColor: [79, 70, 229], textColor: [255, 255, 255], fontSize: 7.5, fontStyle: 'bold' },
        bodyStyles: { fontSize: 7, textColor: [51, 65, 85] },
        alternateRowStyles: { fillColor: [248, 250, 252] },
      });

      doc.save(`Vendor_Master_Tally_${new Date().toISOString().slice(0, 10)}.pdf`);
      toast.success('Vendor PDF report downloaded!');
      setShowExportDropdown(false);
    } catch {
      toast.error('Failed to export PDF report');
    } finally {
      setExporting(false);
    }
  };

  // Export Excel (.xlsx — Tally-synced fields only — exports all matching records)
  const handleExportExcel = async () => {
    try {
      setExporting(true);
      const list = await fetchVendorsForExport();
      if (list.length === 0) {
        toast.error('No vendors to export');
        setShowExportDropdown(false);
        return;
      }

      const rows = list.map((v) => ({
        'Vendor Name': v.vendorName || v.companyName || '',
        'Alias': v.tallySync?.alias || '',
        'GSTIN': v.financialInfo?.gstNumber || v.gstin || '',
        'GST Registration Type': v.tallySync?.gstRegistrationType || '',
        'PAN': v.financialInfo?.panNumber || '',
        'Contact Person': v.contactPerson || v.primaryContact?.contactPerson || '',
        'Phone / Mobile': v.phone || v.primaryContact?.mobileNumber || v.mobile || '',
        'Email': v.email || v.primaryContact?.email || '',
        'Address Line 1': v.registeredOffice?.addressLine1 || '',
        'Address Line 2': v.registeredOffice?.addressLine2 || '',
        'State': v.registeredOffice?.state || '',
        'Pincode': v.registeredOffice?.pincode || '',
        'Country': v.registeredOffice?.country || 'India',
        'Credit Days': Number(v.creditPeriod || 0),
        'Opening Balance': Number(v.tallySync?.openingBalance || 0),
        'Closing Balance': Number(v.tallySync?.closingBalance || 0),
      }));

      const ws = XLSX.utils.json_to_sheet(rows);
      ws['!cols'] = [
        { wch: 34 }, { wch: 16 }, { wch: 18 }, { wch: 18 }, { wch: 14 },
        { wch: 22 }, { wch: 16 }, { wch: 26 }, { wch: 30 }, { wch: 26 },
        { wch: 18 }, { wch: 10 }, { wch: 12 }, { wch: 12 }, { wch: 15 }, { wch: 15 },
      ];
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Vendors');
      XLSX.writeFile(wb, `Vendor_Master_Tally_${new Date().toISOString().slice(0, 10)}.xlsx`);
      toast.success('Vendor Excel report downloaded!');
      setShowExportDropdown(false);
    } catch {
      toast.error('Failed to export Excel report');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="p-4 md:p-6 space-y-5 bg-slate-50/70 min-h-screen">
      {/* Curved Header Box (Matching Customer Master) */}
      <header className="px-6 py-4 bg-white rounded-2xl border border-slate-200 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-3.5">
          <div className="w-10 h-10 bg-indigo-600 text-white rounded-xl flex items-center justify-center shrink-0 shadow-xs">
            <Building2 className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-slate-900 leading-tight">Vendor Master</h1>
            <p className="text-xs text-slate-500">
              Tally-synced Vendor Directory • Click any vendor row to view full contacts, bank details, documents & materials
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap shrink-0">
          {/* Export Dropdown (PDF & Excel — Tally fields only) */}
          <div className="relative" ref={exportDropdownRef}>
            <button
              type="button"
              disabled={exporting}
              onClick={() => setShowExportDropdown(!showExportDropdown)}
              className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs rounded-xl transition-colors shadow-xs whitespace-nowrap disabled:opacity-60"
            >
              {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
              <span>{exporting ? 'Exporting...' : 'Export Report'}</span>
            </button>
            {showExportDropdown && (
              <div className="absolute right-0 mt-1.5 w-48 bg-white border border-slate-200 rounded-xl shadow-xl z-30 py-1.5 text-xs font-semibold text-slate-700">
                <button
                  type="button"
                  onClick={() => { setShowExportDropdown(false); handleExportPDF(); }}
                  className="w-full text-left px-3.5 py-2 hover:bg-indigo-50 hover:text-indigo-700 flex items-center gap-2"
                >
                  <FileText className="w-4 h-4 text-rose-500" /> Export as PDF
                </button>
                <button
                  type="button"
                  onClick={() => { setShowExportDropdown(false); handleExportExcel(); }}
                  className="w-full text-left px-3.5 py-2 hover:bg-emerald-50 hover:text-emerald-700 flex items-center gap-2"
                >
                  <FileSpreadsheet className="w-4 h-4 text-emerald-600" /> Export as Excel (.xlsx)
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Curved Summary Metrics Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white px-5 py-4 rounded-2xl border border-slate-200 shadow-xs flex items-center gap-3.5">
          <div className="w-10 h-10 bg-indigo-50 text-indigo-600 rounded-xl border border-indigo-100 flex items-center justify-center shrink-0">
            <Building2 className="w-5 h-5" />
          </div>
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Total Vendors</p>
            <p className="text-xl font-extrabold text-slate-900 leading-tight mt-0.5">{stats.totalVendors}</p>
          </div>
        </div>

        <div className="bg-white px-5 py-4 rounded-2xl border border-slate-200 shadow-xs flex items-center gap-3.5">
          <div className="w-10 h-10 bg-sky-50 text-sky-600 rounded-xl border border-sky-100 flex items-center justify-center shrink-0">
            <Layers className="w-5 h-5" />
          </div>
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Materials Supplied</p>
            <p className="text-xl font-extrabold text-slate-900 leading-tight mt-0.5">{stats.totalMaterials}</p>
          </div>
        </div>

        <div className="bg-white px-5 py-4 rounded-2xl border border-slate-200 shadow-xs flex items-center gap-3.5">
          <div className="w-10 h-10 bg-violet-50 text-violet-600 rounded-xl border border-violet-100 flex items-center justify-center shrink-0">
            <MapPin className="w-5 h-5" />
          </div>
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Vendor States / Cities</p>
            <p className="text-xl font-extrabold text-slate-900 leading-tight mt-0.5">
              {stats.uniqueLocations}
            </p>
          </div>
        </div>
      </div>

      {/* Curved Tally Vendor Sync Card */}
      <TallyVendorSyncBox erpCount={stats.totalVendors} onSynced={fetchVendors} />

      {/* Curved Main Directory Table Card (Front table shows ONLY Tally-synced info; ERP-only details stay in Details Modal) */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        {/* Integrated Search & Results Toolbar */}
        <div className="px-5 py-3.5 border-b border-slate-200 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-xl">
            <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder="Search by Vendor Name, GSTIN, PAN, Contact, Phone, Email, Address, State..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setCurrentPage(1);
                setLoading(true);
              }}
              className="w-full pl-10 pr-4 py-2 bg-slate-50 border border-slate-300/80 rounded-xl text-xs font-medium text-slate-800 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400 transition-colors"
            />
          </div>
          <div className="text-xs font-semibold text-slate-500 shrink-0">
            Showing <strong className="text-slate-800">{vendors.length}</strong> of{' '}
            <strong className="text-slate-800">{totalFiltered}</strong> vendors
          </div>
        </div>

        {/* Tally-Synced Vendor Directory Table */}
        {loading ? (
          <div className="py-20 text-center">
            <Loader2 className="w-7 h-7 animate-spin text-indigo-600 mx-auto" />
            <p className="text-xs font-semibold text-slate-400 mt-2">Loading Vendor Directory...</p>
          </div>
        ) : vendors.length === 0 ? (
          <div className="py-20 text-center space-y-2.5">
            <Building2 className="w-10 h-10 text-slate-300 mx-auto" />
            <p className="text-sm font-bold text-slate-700">No Vendors Found</p>
            <p className="text-xs text-slate-400">Try adjusting your search query or sync vendors from Tally.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-indigo-50/70 border-b border-indigo-100 text-[11px] font-bold text-indigo-900/80 uppercase tracking-wider">
                  <th className="px-4 py-3">Vendor Name</th>
                  <th className="px-3.5 py-3">GSTIN & PAN</th>
                  <th className="px-3.5 py-3">Contact Details</th>
                  <th className="px-3.5 py-3">Address & State</th>
                  <th className="px-3.5 py-3">Credit & Balance</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs font-medium text-slate-700">
                {vendors.map((vendor) => {
                  const vendorTitle = vendor.vendorName || vendor.companyName || '—';
                  const gstNumber = vendor.financialInfo?.gstNumber || vendor.gstin || '';
                  const panNumber = vendor.financialInfo?.panNumber || '';
                  const regType = vendor.tallySync?.gstRegistrationType || '';
                  const contactName = vendor.contactPerson || vendor.primaryContact?.contactPerson || '';
                  const phoneVal = vendor.phone || vendor.primaryContact?.mobileNumber || vendor.mobile || '';
                  const emailVal = vendor.email || vendor.primaryContact?.email || '';
                  const addrLine = [vendor.registeredOffice?.addressLine1, vendor.registeredOffice?.addressLine2]
                    .filter(Boolean)
                    .join(', ') || vendor.address || '';
                  const statePin = [vendor.registeredOffice?.state, vendor.registeredOffice?.pincode]
                    .filter(Boolean)
                    .join(' - ');
                  const closingBal = Number(vendor.tallySync?.closingBalance || 0);
                  const openingBal = Number(vendor.tallySync?.openingBalance || 0);

                  return (
                    <tr
                      key={vendor._id}
                      onClick={() => handleViewVendor(vendor)}
                      className="hover:bg-indigo-50/40 transition-colors cursor-pointer"
                    >
                      {/* Vendor Name & Alias (No Sundry Creditors label) */}
                      <td className="px-4 py-3 max-w-[280px]">
                        <p className="font-bold text-slate-900 text-xs truncate" title={vendorTitle}>
                          {vendorTitle}
                        </p>
                        {vendor.tallySync?.alias && (
                          <p className="text-[10px] text-slate-400 font-semibold truncate mt-0.5">
                            Alias: {vendor.tallySync.alias}
                          </p>
                        )}
                      </td>

                      {/* GSTIN & PAN */}
                      <td className="px-3.5 py-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span className={`font-mono text-[11px] font-bold ${gstNumber ? 'text-slate-800' : 'text-slate-400'}`}>
                            {gstNumber || 'No GSTIN'}
                          </span>
                          {regType && (
                            <span className="px-1.5 py-0.5 bg-emerald-50 text-emerald-700 border border-emerald-100 rounded text-[9px] font-bold">
                              {regType}
                            </span>
                          )}
                        </div>
                        {panNumber && (
                          <p className="text-[10px] font-mono text-slate-500 mt-0.5">PAN: {panNumber}</p>
                        )}
                      </td>

                      {/* Contact Details (Tally) */}
                      <td className="px-3.5 py-3 max-w-[220px]">
                        <p className="font-semibold text-slate-900 text-xs truncate">
                          {contactName || phoneVal || '—'}
                        </p>
                        {(contactName && phoneVal) && (
                          <p className="text-[10px] text-slate-500 font-medium truncate">{phoneVal}</p>
                        )}
                        {emailVal && (
                          <p className="text-[10px] text-slate-400 font-medium truncate" title={emailVal}>
                            {emailVal}
                          </p>
                        )}
                      </td>

                      {/* Address & State (Tally) */}
                      <td className="px-3.5 py-3 max-w-[260px]">
                        <p className="text-slate-700 text-xs truncate" title={addrLine}>
                          {addrLine || '—'}
                        </p>
                        {statePin && (
                          <p className="text-[10px] text-slate-400 font-semibold mt-0.5 truncate">
                            {statePin}
                          </p>
                        )}
                      </td>

                      {/* Credit Period & Tally Balance */}
                      <td className="px-3.5 py-3 whitespace-nowrap">
                        <div className="text-[11px] font-bold text-slate-800">
                          {vendor.creditPeriod ? `${vendor.creditPeriod} Days` : '—'}
                        </div>
                        {(closingBal !== 0 || openingBal !== 0) && (
                          <div className="text-[10px] font-mono font-semibold text-slate-500 mt-0.5">
                            {closingBal !== 0 ? `Bal: ₹${formatBalanceVal(closingBal)}` : `Open: ₹${formatBalanceVal(openingBal)}`}
                          </div>
                        )}
                      </td>

                      {/* Actions */}
                      <td className="px-4 py-3 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-end gap-0.5">
                          <button
                            onClick={(e) => handleOpenModal(vendor, e)}
                            className="p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors"
                            title="Edit Vendor"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={(e) => { e.stopPropagation(); setDeleteConfirm({ show: true, id: vendor._id }); }}
                            className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
                            title="Delete Vendor"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination Footer */}
        {totalFiltered > 0 && (
          <div className="px-5 py-3.5 bg-slate-50/80 border-t border-slate-200 flex items-center justify-between text-xs font-semibold text-slate-500">
            <p>Showing {((currentPage - 1) * itemsPerPage) + 1} to {Math.min(currentPage * itemsPerPage, totalFiltered)} of {totalFiltered} records</p>
            <div className="flex items-center gap-2">
              <button
                disabled={currentPage === 1}
                onClick={() => goToPage(currentPage - 1)}
                className="p-1.5 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg disabled:opacity-40 transition-colors"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span>Page {currentPage} of {totalPages}</span>
              <button
                disabled={currentPage === totalPages}
                onClick={() => goToPage(currentPage + 1)}
                className="p-1.5 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg disabled:opacity-40 transition-colors"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* CREATE / EDIT VENDOR MODAL */}
      <AnimatePresence>
        {showModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[9999] bg-slate-900/40 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white rounded-3xl border border-slate-200 shadow-2xl max-w-5xl w-full my-8 overflow-hidden flex flex-col max-h-[90vh]"
            >
              {/* Header */}
              <div className="p-6 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
                <div className="flex items-center gap-3">
                  <div className="p-3 bg-indigo-50 text-indigo-600 rounded-2xl border border-indigo-100">
                    <Building2 className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 className="font-extrabold text-slate-900 text-base">
                      {editingVendor ? `Edit Vendor: ${editingVendor.vendorName || editingVendor.companyName}` : 'Add New Vendor'}
                    </h3>
                    <p className="text-xs font-medium text-slate-500">Fill in vendor master details</p>
                  </div>
                </div>
                <button onClick={() => setShowModal(false)} className="text-slate-400 hover:text-slate-600 p-2 rounded-xl">
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Navigation Tabs */}
              <div className="flex border-b border-slate-200 bg-slate-50/50 px-6 gap-1 overflow-x-auto text-xs font-extrabold scrollbar-none">
                {[
                  { id: 'basic', label: '1. Basic Info', icon: Building2 },
                  { id: 'address', label: '2. Address', icon: MapPin },
                  { id: 'contacts', label: '3. Contacts', icon: Users },
                  { id: 'financialBank', label: '4. Financial & Bank', icon: CreditCard },
                  { id: 'documents', label: '5. Documents *', icon: FileText },
                  { id: 'materials', label: '6. Materials Supplied', icon: Layers },
                ].map(t => {
                  const IconComponent = t.icon;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setFormTab(t.id)}
                      className={`flex items-center gap-2 px-4 py-3.5 border-b-2 transition-all whitespace-nowrap ${formTab === t.id
                        ? 'border-indigo-600 text-indigo-600 bg-white'
                        : 'border-transparent text-slate-500 hover:text-slate-800'
                        }`}
                    >
                      <IconComponent className="w-4 h-4" />
                      {t.label}
                    </button>
                  );
                })}
              </div>

              {/* Form Content */}
              <form onSubmit={handleSubmit} className="p-6 overflow-y-auto space-y-6 flex-1 text-xs font-semibold">
                {/* TAB 1: BASIC INFO */}
                {formTab === 'basic' && (
                  <div className="space-y-4">
                    <h4 className="font-bold text-slate-900 text-sm border-b border-slate-100 pb-2">1. Basic Information</h4>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Vendor Name *</label>
                        <input
                          type="text"
                          required
                          value={formData.vendorName}
                          onChange={(e) => setFormData({ ...formData, vendorName: e.target.value })}
                          placeholder="e.g. Acme Supplies Pvt Ltd"
                          className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Industry Sector</label>
                        <input
                          type="text"
                          value={formData.industry}
                          onChange={(e) => setFormData({ ...formData, industry: e.target.value })}
                          placeholder="e.g. Textiles, Electronics"
                          className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Delivery Period (Days)</label>
                        <input
                          type="number"
                          min="0"
                          value={formData.deliveryPeriod}
                          onChange={(e) => setFormData({ ...formData, deliveryPeriod: Number(e.target.value) })}
                          placeholder="e.g. 15"
                          className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Date of Incorporation</label>
                        <input
                          type="date"
                          value={formData.dateOfIncorporation}
                          onChange={(e) => setFormData({ ...formData, dateOfIncorporation: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block font-bold text-slate-700 mb-1">Description</label>
                      <textarea
                        rows={3}
                        value={formData.description}
                        onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                        placeholder="Add vendor overview or description details..."
                        className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                      />
                    </div>
                  </div>
                )}

                {/* TAB 2: ADDRESS */}
                {formTab === 'address' && (
                  <div className="space-y-4">
                    <h4 className="font-bold text-slate-900 text-sm border-b border-slate-100 pb-2">Registered Address</h4>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Address Line 1</label>
                        <input
                          type="text"
                          value={formData.registeredOffice.addressLine1}
                          onChange={(e) => setFormData({ ...formData, registeredOffice: { ...formData.registeredOffice, addressLine1: e.target.value } })}
                          placeholder="Building name, street..."
                          className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Address Line 2</label>
                        <input
                          type="text"
                          value={formData.registeredOffice.addressLine2}
                          onChange={(e) => setFormData({ ...formData, registeredOffice: { ...formData.registeredOffice, addressLine2: e.target.value } })}
                          placeholder="Plot / Industrial Estate..."
                          className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">City</label>
                        <input
                          type="text"
                          value={formData.registeredOffice.city}
                          onChange={(e) => setFormData({ ...formData, registeredOffice: { ...formData.registeredOffice, city: e.target.value } })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">State</label>
                        <input
                          type="text"
                          value={formData.registeredOffice.state}
                          onChange={(e) => setFormData({ ...formData, registeredOffice: { ...formData.registeredOffice, state: e.target.value } })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Country</label>
                        <input
                          type="text"
                          value={formData.registeredOffice.country}
                          onChange={(e) => setFormData({ ...formData, registeredOffice: { ...formData.registeredOffice, country: e.target.value } })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Pincode</label>
                        <input
                          type="text"
                          value={formData.registeredOffice.pincode}
                          onChange={(e) => setFormData({ ...formData, registeredOffice: { ...formData.registeredOffice, pincode: e.target.value } })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* TAB 3: CONTACTS */}
                {formTab === 'contacts' && (
                  <div className="space-y-6">
                    <div>
                      <h4 className="font-bold text-slate-900 text-sm border-b border-slate-100 pb-2 mb-3">Primary Contact Person</h4>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-3">
                        <div>
                          <label className="block font-bold text-slate-700 mb-1">Contact Person Name</label>
                          <input
                            type="text"
                            value={formData.primaryContact.contactPerson}
                            onChange={(e) => setFormData({ ...formData, primaryContact: { ...formData.primaryContact, contactPerson: e.target.value } })}
                            placeholder="John Doe"
                            className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                          />
                        </div>
                        <div>
                          <label className="block font-bold text-slate-700 mb-1">Designation</label>
                          <input
                            type="text"
                            value={formData.primaryContact.designation}
                            onChange={(e) => setFormData({ ...formData, primaryContact: { ...formData.primaryContact, designation: e.target.value } })}
                            placeholder="Sales Head / Director"
                            className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                          <label className="block font-bold text-slate-700 mb-1">Mobile Number</label>
                          <input
                            type="text"
                            value={formData.primaryContact.mobileNumber}
                            onChange={(e) => setFormData({ ...formData, primaryContact: { ...formData.primaryContact, mobileNumber: e.target.value } })}
                            placeholder="+91 9876543210"
                            className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                          />
                        </div>
                        <div>
                          <label className="block font-bold text-slate-700 mb-1">Email</label>
                          <input
                            type="email"
                            value={formData.primaryContact.email}
                            onChange={(e) => setFormData({ ...formData, primaryContact: { ...formData.primaryContact, email: e.target.value } })}
                            placeholder="john@vendor.com"
                            className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Department Contacts */}
                    <div className="space-y-4 pt-2">
                      <h4 className="font-bold text-slate-900 text-sm border-b border-slate-100 pb-2">Department Contacts</h4>

                      {/* Purchase Department */}
                      <div className="bg-slate-50/70 p-4 rounded-2xl border border-slate-200 space-y-3">
                        <h5 className="font-extrabold text-slate-800 text-xs flex items-center gap-1.5">
                          <Users className="w-4 h-4 text-indigo-600" />
                          Purchase Department Contact
                        </h5>
                        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 bg-white p-3.5 rounded-xl border border-slate-200">
                          <div>
                            <label className="block font-bold text-slate-600 mb-1">Contact Name</label>
                            <input
                              type="text"
                              placeholder="Purchase Contact Name"
                              value={formData.departmentContacts.purchase?.name || ''}
                              onChange={(e) => setFormData({
                                ...formData,
                                departmentContacts: {
                                  ...formData.departmentContacts,
                                  purchase: { ...formData.departmentContacts.purchase, name: e.target.value }
                                }
                              })}
                              className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="block font-bold text-slate-600 mb-1">Designation</label>
                            <input
                              type="text"
                              placeholder="e.g. Purchase Executive"
                              value={formData.departmentContacts.purchase?.designation || ''}
                              onChange={(e) => setFormData({
                                ...formData,
                                departmentContacts: {
                                  ...formData.departmentContacts,
                                  purchase: { ...formData.departmentContacts.purchase, designation: e.target.value }
                                }
                              })}
                              className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="block font-bold text-slate-600 mb-1">Mobile</label>
                            <input
                              type="text"
                              placeholder="Mobile Number"
                              value={formData.departmentContacts.purchase?.mobile || ''}
                              onChange={(e) => setFormData({
                                ...formData,
                                departmentContacts: {
                                  ...formData.departmentContacts,
                                  purchase: { ...formData.departmentContacts.purchase, mobile: e.target.value }
                                }
                              })}
                              className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="block font-bold text-slate-600 mb-1">Email</label>
                            <input
                              type="email"
                              placeholder="Email Address"
                              value={formData.departmentContacts.purchase?.email || ''}
                              onChange={(e) => setFormData({
                                ...formData,
                                departmentContacts: {
                                  ...formData.departmentContacts,
                                  purchase: { ...formData.departmentContacts.purchase, email: e.target.value }
                                }
                              })}
                              className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 focus:outline-none"
                            />
                          </div>
                        </div>
                      </div>

                      {/* Accounts Department */}
                      <div className="bg-slate-50/70 p-4 rounded-2xl border border-slate-200 space-y-3">
                        <h5 className="font-extrabold text-slate-800 text-xs flex items-center gap-1.5">
                          <Users className="w-4 h-4 text-indigo-600" />
                          Accounts Department Contact
                        </h5>
                        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 bg-white p-3.5 rounded-xl border border-slate-200">
                          <div>
                            <label className="block font-bold text-slate-600 mb-1">Contact Name</label>
                            <input
                              type="text"
                              placeholder="Accounts Contact Name"
                              value={formData.departmentContacts.accounts?.name || ''}
                              onChange={(e) => setFormData({
                                ...formData,
                                departmentContacts: {
                                  ...formData.departmentContacts,
                                  accounts: { ...formData.departmentContacts.accounts, name: e.target.value }
                                }
                              })}
                              className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="block font-bold text-slate-600 mb-1">Designation</label>
                            <input
                              type="text"
                              placeholder="e.g. Accounts Manager"
                              value={formData.departmentContacts.accounts?.designation || ''}
                              onChange={(e) => setFormData({
                                ...formData,
                                departmentContacts: {
                                  ...formData.departmentContacts,
                                  accounts: { ...formData.departmentContacts.accounts, designation: e.target.value }
                                }
                              })}
                              className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="block font-bold text-slate-600 mb-1">Mobile</label>
                            <input
                              type="text"
                              placeholder="Mobile Number"
                              value={formData.departmentContacts.accounts?.mobile || ''}
                              onChange={(e) => setFormData({
                                ...formData,
                                departmentContacts: {
                                  ...formData.departmentContacts,
                                  accounts: { ...formData.departmentContacts.accounts, mobile: e.target.value }
                                }
                              })}
                              className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="block font-bold text-slate-600 mb-1">Email</label>
                            <input
                              type="email"
                              placeholder="Email Address"
                              value={formData.departmentContacts.accounts?.email || ''}
                              onChange={(e) => setFormData({
                                ...formData,
                                departmentContacts: {
                                  ...formData.departmentContacts,
                                  accounts: { ...formData.departmentContacts.accounts, email: e.target.value }
                                }
                              })}
                              className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 focus:outline-none"
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* TAB 4: FINANCIAL & BANK */}
                {formTab === 'financialBank' && (
                  <div className="space-y-6">
                    <div>
                      <h4 className="font-bold text-slate-900 text-sm border-b border-slate-100 pb-2 mb-4">Financial & Tax Details</h4>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                        <div>
                          <label className="block font-bold text-slate-700 mb-1">PAN Number</label>
                          <input
                            type="text"
                            value={formData.financialInfo.panNumber}
                            onChange={(e) => setFormData({ ...formData, financialInfo: { ...formData.financialInfo, panNumber: e.target.value } })}
                            placeholder="ABCDE1234F"
                            className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                          />
                        </div>
                        <div>
                          <label className="block font-bold text-slate-700 mb-1">GSTIN Number</label>
                          <input
                            type="text"
                            value={formData.financialInfo.gstNumber}
                            onChange={(e) => setFormData({ ...formData, financialInfo: { ...formData.financialInfo, gstNumber: e.target.value } })}
                            placeholder="27ABCDE1234F1Z5"
                            className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                          <label className="block font-bold text-slate-700 mb-1">MSME Reg Number</label>
                          <input
                            type="text"
                            value={formData.financialInfo.msmeNumber}
                            onChange={(e) => setFormData({ ...formData, financialInfo: { ...formData.financialInfo, msmeNumber: e.target.value } })}
                            placeholder="UDYAM-MH-00-1234567"
                            className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                          />
                        </div>
                        <div>
                          <label className="block font-bold text-slate-700 mb-1">MSME Category</label>
                          <select
                            value={formData.financialInfo.msmeCategory}
                            onChange={(e) => setFormData({ ...formData, financialInfo: { ...formData.financialInfo, msmeCategory: e.target.value } })}
                            className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 font-bold"
                          >
                            <option value="small">Small</option>
                            <option value="mid">Mid</option>
                            <option value="big">Big</option>
                            <option value="large">Large</option>
                            <option value="very large">Very Large</option>
                          </select>
                        </div>
                      </div>
                    </div>

                    <div>
                      <h4 className="font-bold text-slate-900 text-sm border-b border-slate-100 pb-2 mb-4">Bank Account Details</h4>
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
                        <div>
                          <label className="block font-bold text-slate-700 mb-1">Bank Name</label>
                          <input
                            type="text"
                            value={formData.bankDetails.bankName}
                            onChange={(e) => setFormData({ ...formData, bankDetails: { ...formData.bankDetails, bankName: e.target.value } })}
                            placeholder="HDFC Bank / SBI"
                            className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                          />
                        </div>
                        <div>
                          <label className="block font-bold text-slate-700 mb-1">Account Number</label>
                          <input
                            type="text"
                            value={formData.bankDetails.accountNumber}
                            onChange={(e) => setFormData({ ...formData, bankDetails: { ...formData.bankDetails, accountNumber: e.target.value } })}
                            placeholder="50200012345678"
                            className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                          />
                        </div>
                        <div>
                          <label className="block font-bold text-slate-700 mb-1">IFSC Code</label>
                          <input
                            type="text"
                            value={formData.bankDetails.ifscCode}
                            onChange={(e) => setFormData({ ...formData, bankDetails: { ...formData.bankDetails, ifscCode: e.target.value } })}
                            placeholder="HDFC0001234"
                            className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <div>
                          <label className="block font-bold text-slate-700 mb-1">Branch Name</label>
                          <input
                            type="text"
                            value={formData.bankDetails.branchName}
                            onChange={(e) => setFormData({ ...formData, bankDetails: { ...formData.bankDetails, branchName: e.target.value } })}
                            placeholder="Kothrud Branch"
                            className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                          />
                        </div>
                        <div>
                          <label className="block font-bold text-slate-700 mb-1">Account Type</label>
                          <select
                            value={formData.bankDetails.accountType}
                            onChange={(e) => setFormData({ ...formData, bankDetails: { ...formData.bankDetails, accountType: e.target.value } })}
                            className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 font-bold"
                          >
                            <option value="Current">Current Account</option>
                            <option value="Savings">Savings Account</option>
                          </select>
                        </div>
                        <div>
                          <label className="block font-bold text-slate-700 mb-1">Bank Address</label>
                          <input
                            type="text"
                            value={formData.bankDetails.bankAddress}
                            onChange={(e) => setFormData({ ...formData, bankDetails: { ...formData.bankDetails, bankAddress: e.target.value } })}
                            placeholder="City, Pin..."
                            className="w-full bg-slate-50 border border-slate-200 rounded-2xl p-3 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* TAB 5: DOCUMENTS */}
                {formTab === 'documents' && (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                      <h4 className="font-bold text-slate-900 text-sm">Document Uploads</h4>
                      <span className="text-[11px] font-extrabold text-rose-600 bg-rose-50 px-3 py-1 rounded-full">
                        * All Documents are Compulsory
                      </span>
                    </div>
                    <div className="space-y-3">
                      {formData.documents.map((doc, idx) => (
                        <div key={idx} className="p-4 bg-slate-50 rounded-2xl border border-slate-200 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
                          <div className="flex items-center gap-3">
                            <div className="p-3 bg-indigo-100 text-indigo-600 rounded-xl font-bold">
                              <FileText className="w-5 h-5" />
                            </div>
                            <div>
                              <div className="font-bold text-slate-900 text-xs flex items-center gap-1">
                                {doc.docType} <span className="text-rose-500 font-extrabold">*</span>
                              </div>
                              {doc.fileUrl ? (
                                <a href={doc.fileUrl} target="_blank" rel="noreferrer" className="text-[11px] text-indigo-600 hover:underline flex items-center gap-1 font-mono mt-0.5 font-bold">
                                  ✓ View File URL ({doc.docName || 'Document'})
                                </a>
                              ) : (
                                <span className="text-[11px] text-rose-500 font-bold">Upload required (Compulsory)</span>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-3 w-full md:w-auto">
                            <label className="cursor-pointer bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold px-4 py-2.5 rounded-xl flex items-center gap-2 text-xs transition-all shadow-md shadow-indigo-600/20">
                              {uploadingDoc[idx] ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                              {doc.fileUrl ? 'Replace File' : 'Upload File *'}
                              <input
                                type="file"
                                accept="image/*,application/pdf"
                                className="hidden"
                                onChange={(e) => handleDocumentFileUpload(idx, e.target.files[0])}
                              />
                            </label>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* TAB 6: MATERIALS SUPPLIED */}
                {formTab === 'materials' && (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                      <div>
                        <h4 className="font-bold text-slate-900 text-sm">6. Materials Supplied Section</h4>
                        <p className="text-[11px] font-semibold text-slate-500">Select raw materials & components supplied by this vendor from Material Master</p>
                      </div>
                      <span className="px-3 py-1 bg-indigo-50 text-indigo-700 font-extrabold text-xs rounded-full border border-indigo-100">
                        {formData.materialsSupplied?.length || 0} Selected
                      </span>
                    </div>

                    {allMaterials.length === 0 ? (
                      <div className="p-8 text-center bg-slate-50 rounded-2xl border border-dashed border-slate-200 space-y-2">
                        <Layers className="w-8 h-8 mx-auto text-slate-400" />
                        <p className="text-slate-500 font-bold">No materials registered in Material Master yet.</p>
                      </div>
                    ) : (
                      <div className="space-y-4">
                        {/* Dropdown Material Selector from Material Master List */}
                        <div className="flex items-center gap-3 bg-slate-50 p-3 rounded-2xl border border-slate-200">
                          <select
                            onChange={(e) => {
                              const selectedId = e.target.value;
                              if (!selectedId) return;
                              const mat = allMaterials.find(m => m._id === selectedId);
                              if (mat) {
                                const current = formData.materialsSupplied || [];
                                const exists = current.some(item => (typeof item.material === 'object' ? item.material?._id : item.material) === mat._id || item === mat._id);
                                if (!exists) {
                                  setFormData({
                                    ...formData,
                                    materialsSupplied: [
                                      ...current,
                                      { material: mat._id, materialName: mat.name, fastestDeliveryPeriod: formData.deliveryPeriod || 3, maxStockSupply: 1000 }
                                    ]
                                  });
                                }
                              }
                              e.target.value = '';
                            }}
                            className="w-full bg-white border border-slate-200 rounded-xl p-2.5 text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                          >
                            <option value="">+ Click to Select & Add Material from Material Master List...</option>
                            {allMaterials.map(m => (
                              <option key={m._id} value={m._id}>
                                {m.name} ({m.code}) — {m.category ? m.category.replace('_', ' ') : 'Raw Material'}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 max-h-52 overflow-y-auto pr-1">
                          {allMaterials.map((mat) => {
                            const selectedItem = (formData.materialsSupplied || []).find(
                              item => (typeof item.material === 'object' ? item.material?._id : item.material) === mat._id || item === mat._id
                            );
                            const isSelected = !!selectedItem;
                            return (
                              <div
                                key={mat._id}
                                onClick={() => {
                                  const current = formData.materialsSupplied || [];
                                  let updated;
                                  if (isSelected) {
                                    updated = current.filter(item => (typeof item.material === 'object' ? item.material?._id : item.material) !== mat._id && item !== mat._id);
                                  } else {
                                    updated = [...current, { material: mat._id, materialName: mat.name, fastestDeliveryPeriod: formData.deliveryPeriod || 3, maxStockSupply: 1000 }];
                                  }
                                  setFormData({ ...formData, materialsSupplied: updated });
                                }}
                                className={`p-3.5 rounded-2xl border cursor-pointer transition-all flex items-center justify-between ${isSelected
                                    ? 'bg-indigo-50/80 border-indigo-500 shadow-xs'
                                    : 'bg-slate-50/60 border-slate-200 hover:border-indigo-300'
                                  }`}
                              >
                                <div className="flex items-center gap-3">
                                  <div className={`w-5 h-5 rounded-md flex items-center justify-center text-xs font-bold transition-all ${isSelected ? 'bg-indigo-600 text-white' : 'border border-slate-300 bg-white'
                                    }`}>
                                    {isSelected && '✓'}
                                  </div>
                                  <div>
                                    <p className="font-extrabold text-slate-900 text-xs">{mat.name}</p>
                                    <span className="text-[10px] font-mono text-indigo-600 font-bold">{mat.code}</span>
                                  </div>
                                </div>
                                <span className="px-2 py-0.5 bg-white text-slate-600 rounded text-[10px] font-bold border border-slate-200">
                                  {mat.category ? mat.category.replace('_', ' ') : 'Raw Material'}
                                </span>
                              </div>
                            );
                          })}
                        </div>

                        {/* Configure Delivery & Supply per Selected Material */}
                        {(formData.materialsSupplied && formData.materialsSupplied.length > 0) && (
                          <div className="space-y-3 pt-3 border-t border-slate-200">
                            <h5 className="font-extrabold text-slate-800 text-xs flex items-center gap-2">
                              <Clock className="w-4 h-4 text-indigo-600" /> Material Delivery Period & Supply Capacities
                            </h5>
                            <div className="space-y-2.5 max-h-56 overflow-y-auto pr-1">
                              {formData.materialsSupplied.map((item, idx) => {
                                const matId = typeof item.material === 'object' ? item.material?._id : item.material;
                                const matObj = allMaterials.find(m => m._id === matId) || {};
                                const matName = item.materialName || matObj.name || 'Material';

                                return (
                                  <div key={idx} className="p-3 bg-slate-50 rounded-2xl border border-slate-200 grid grid-cols-1 md:grid-cols-7 gap-3 items-center">
                                    <div className="md:col-span-2">
                                      <p className="font-extrabold text-slate-900 text-xs">{matName}</p>
                                      <span className="text-[10px] font-mono text-indigo-600 font-bold">{matObj.code || 'MAT'}</span>
                                    </div>
                                    <div className="md:col-span-2">
                                      <label className="block text-[10px] font-bold text-slate-600 mb-1">Fastest Delivery (Days)</label>
                                      <input
                                        type="number"
                                        min="0"
                                        value={item.fastestDeliveryPeriod ?? 0}
                                        onChange={(e) => {
                                          const updated = [...formData.materialsSupplied];
                                          updated[idx] = { ...updated[idx], fastestDeliveryPeriod: Number(e.target.value) };
                                          setFormData({ ...formData, materialsSupplied: updated });
                                        }}
                                        className="w-full p-2 bg-white border border-slate-200 rounded-xl text-xs font-bold text-indigo-600"
                                      />
                                    </div>
                                    <div className="md:col-span-2">
                                      <label className="block text-[10px] font-bold text-slate-600 mb-1">Max Supply Capacity</label>
                                      <input
                                        type="number"
                                        min="0"
                                        value={item.maxStockSupply ?? 0}
                                        onChange={(e) => {
                                          const updated = [...formData.materialsSupplied];
                                          updated[idx] = { ...updated[idx], maxStockSupply: Number(e.target.value) };
                                          setFormData({ ...formData, materialsSupplied: updated });
                                        }}
                                        className="w-full p-2 bg-white border border-slate-200 rounded-xl text-xs font-bold text-emerald-600"
                                      />
                                    </div>
                                    <div className="md:col-span-1 flex justify-end pt-3 md:pt-0">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const updated = formData.materialsSupplied.filter((_, i) => i !== idx);
                                          setFormData({ ...formData, materialsSupplied: updated });
                                        }}
                                        className="p-2 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-xl transition-colors"
                                        title="Remove Material"
                                      >
                                        <Trash2 className="w-4 h-4" />
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Footer Buttons */}
                <div className="flex items-center justify-between pt-4 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => handleSaveSection(formTab)}
                    className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 font-extrabold text-slate-700 rounded-2xl transition-all"
                  >
                    Save Draft Section
                  </button>

                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setShowModal(false)}
                      className="px-4 py-2.5 border border-slate-200 font-bold text-slate-600 rounded-2xl hover:bg-slate-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={saving}
                      className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold px-5 py-2.5 rounded-2xl transition-all shadow-lg shadow-indigo-600/20"
                    >
                      {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                      Save Vendor Master
                    </button>
                  </div>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* VIEW DETAILS MODAL */}
      <AnimatePresence>
        {viewVendor && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[9999] bg-slate-900/40 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white rounded-3xl border border-slate-200 shadow-2xl max-w-5xl w-full my-8 overflow-hidden flex flex-col max-h-[90vh]"
            >
              {/* Header (Same UI as Add/Edit Vendor Modal) */}
              <div className="p-6 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
                <div className="flex items-center gap-3">
                  <div className="p-3 bg-indigo-50 text-indigo-600 rounded-2xl border border-indigo-100">
                    <Building2 className="w-6 h-6" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2 mb-0.5">
                      <span className="px-2.5 py-0.5 bg-indigo-50 text-indigo-600 font-mono text-[10px] font-extrabold rounded-md border border-indigo-100">
                        {viewVendor.vendorCode}
                      </span>
                      <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-extrabold ${viewVendor.status === 'Active' || viewVendor.isActive ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600'
                        }`}>
                        {viewVendor.status || 'Active'}
                      </span>
                    </div>
                    <h3 className="font-extrabold text-slate-900 text-base">
                      {viewVendor.vendorName || viewVendor.companyName}
                    </h3>
                    <p className="text-xs font-semibold text-slate-500">{viewVendor.industry || 'General Industry'}</p>
                  </div>
                </div>
                <button onClick={() => setViewVendor(null)} className="text-slate-400 hover:text-slate-600 p-2 rounded-xl">
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Navigation Tabs (Same UI as Add/Edit Vendor Modal) */}
              <div className="flex border-b border-slate-200 bg-slate-50/50 px-6 gap-1 overflow-x-auto text-xs font-extrabold scrollbar-none">
                {[
                  { id: 'basic', label: '1. Basic Info', icon: Building2 },
                  { id: 'address', label: '2. Address', icon: MapPin },
                  { id: 'contacts', label: '3. Contacts', icon: Users },
                  { id: 'financialBank', label: '4. Financial & Bank', icon: CreditCard },
                  { id: 'documents', label: '5. Documents', icon: FileText },
                  { id: 'materials', label: '6. Materials Supplied', icon: Layers },
                ].map(t => {
                  const IconComponent = t.icon;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setViewTab(t.id)}
                      className={`flex items-center gap-2 px-4 py-3.5 border-b-2 transition-all whitespace-nowrap ${viewTab === t.id
                        ? 'border-indigo-600 text-indigo-600 bg-white font-extrabold'
                        : 'border-transparent text-slate-500 hover:text-slate-800'
                        }`}
                    >
                      <IconComponent className="w-4 h-4" />
                      {t.label}
                    </button>
                  );
                })}
              </div>

              {/* View Tab Body */}
              <div className="p-6 overflow-y-auto flex-1 text-xs font-semibold space-y-4 text-slate-700">
                {viewTab === 'basic' && (
                  <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                    <div><span className="text-slate-400 font-bold block">Vendor Name:</span> {viewVendor.vendorName || viewVendor.companyName || '—'}</div>
                    <div><span className="text-slate-400 font-bold block">Vendor Code:</span> <span className="font-mono text-indigo-600 font-extrabold">{viewVendor.vendorCode}</span></div>
                    <div><span className="text-slate-400 font-bold block">Industry:</span> {viewVendor.industry || '—'}</div>
                    <div><span className="text-slate-400 font-bold block">Delivery Period:</span> {viewVendor.deliveryPeriod || viewVendor.creditPeriod || 0} Days</div>
                    <div><span className="text-slate-400 font-bold block">Date of Incorporation:</span> {viewVendor.dateOfIncorporation ? viewVendor.dateOfIncorporation.split('T')[0] : (viewVendor.financialInfo?.dateOfIncorporation ? viewVendor.financialInfo.dateOfIncorporation.split('T')[0] : '—')}</div>
                    <div className="col-span-2"><span className="text-slate-400 font-bold block">Description:</span> {viewVendor.description || viewVendor.remarks || viewVendor.notes || '—'}</div>
                  </div>
                )}

                {viewTab === 'address' && (
                  <div className="space-y-4">
                    <div>
                      <h4 className="font-extrabold text-slate-800 text-xs mb-1">Registered Address:</h4>
                      <p className="bg-slate-50 p-4 rounded-2xl border border-slate-200">
                        {viewVendor.registeredOffice?.addressLine1 || viewVendor.address || 'N/A'}<br />
                        {viewVendor.registeredOffice?.addressLine2 ? `${viewVendor.registeredOffice.addressLine2}\n` : ''}
                        {viewVendor.registeredOffice?.city} {viewVendor.registeredOffice?.state} {viewVendor.registeredOffice?.pincode}
                      </p>
                    </div>
                  </div>
                )}

                {viewTab === 'contacts' && (
                  <div className="space-y-4">
                    <div>
                      <h4 className="font-extrabold text-slate-800 text-xs mb-1">Primary Contact:</h4>
                      <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 grid grid-cols-2 gap-3">
                        <div>Name: {viewVendor.primaryContact?.contactPerson || viewVendor.contactPerson || '—'}</div>
                        <div>Designation: {viewVendor.primaryContact?.designation || '—'}</div>
                        <div>Mobile: {viewVendor.primaryContact?.mobileNumber || viewVendor.mobile || '—'}</div>
                        <div>Email: {viewVendor.primaryContact?.email || viewVendor.email || '—'}</div>
                      </div>
                    </div>

                    {(() => {
                      const pur = extractSingleContact(viewVendor.departmentContacts?.purchase);
                      const acc = extractSingleContact(viewVendor.departmentContacts?.accounts);
                      if (!pur.name && !acc.name) return null;

                      return (
                        <div>
                          <h4 className="font-extrabold text-slate-800 text-xs mb-1">Department Contacts:</h4>
                          <div className="grid grid-cols-2 gap-3">
                            {pur.name && (
                              <div className="bg-indigo-50/50 p-4 rounded-2xl border border-indigo-100">
                                <div className="font-bold text-indigo-900 mb-1">Purchase Department</div>
                                <div className="text-[11px] space-y-0.5">
                                  <div className="font-bold text-slate-800">{pur.name} ({pur.designation || 'Executive'})</div>
                                  <div className="text-slate-500">Mobile: {pur.mobile || '—'} | Email: {pur.email || '—'}</div>
                                </div>
                              </div>
                            )}
                            {acc.name && (
                              <div className="bg-indigo-50/50 p-4 rounded-2xl border border-indigo-100">
                                <div className="font-bold text-indigo-900 mb-1">Accounts Department</div>
                                <div className="text-[11px] space-y-0.5">
                                  <div className="font-bold text-slate-800">{acc.name} ({acc.designation || 'Executive'})</div>
                                  <div className="text-slate-500">Mobile: {acc.mobile || '—'} | Email: {acc.email || '—'}</div>
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                )}

                {viewTab === 'financialBank' && (
                  <div className="space-y-4">
                    <div>
                      <h4 className="font-extrabold text-slate-800 text-xs mb-2">Financial Details</h4>
                      <div className="grid grid-cols-2 md:grid-cols-3 gap-3 bg-slate-50 p-4 rounded-2xl border border-slate-200">
                        <div><span className="text-slate-400 font-bold block">GSTIN / Tax ID:</span> <span className="font-mono font-extrabold text-slate-900">{viewVendor.financialInfo?.gstNumber || viewVendor.gstin || '—'}</span></div>
                        <div><span className="text-slate-400 font-bold block">PAN Number:</span> <span className="font-mono font-extrabold text-slate-900">{viewVendor.financialInfo?.panNumber || '—'}</span></div>
                        <div><span className="text-slate-400 font-bold block">MSME Number:</span> {viewVendor.financialInfo?.msmeNumber || '—'}</div>
                      </div>
                    </div>

                    <div>
                      <h4 className="font-extrabold text-slate-800 text-xs mb-2">Bank Details</h4>
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 bg-slate-50 p-4 rounded-2xl border border-slate-200">
                        <div><span className="text-slate-400 font-bold block">Bank Name:</span> {viewVendor.bankDetails?.bankName || '—'}</div>
                        <div><span className="text-slate-400 font-bold block">Account Number:</span> <span className="font-mono font-extrabold text-slate-900">{viewVendor.bankDetails?.accountNumber || '—'}</span></div>
                        <div><span className="text-slate-400 font-bold block">IFSC Code:</span> <span className="font-mono font-extrabold text-slate-900">{viewVendor.bankDetails?.ifscCode || '—'}</span></div>
                        <div><span className="text-slate-400 font-bold block">Account Type:</span> {viewVendor.bankDetails?.accountType || 'Current'}</div>
                      </div>
                    </div>
                  </div>
                )}

                {viewTab === 'documents' && (
                  <div className="space-y-2">
                    {viewVendor.documents?.length ? viewVendor.documents.map((d, i) => (
                      <div key={i} className="flex justify-between items-center bg-slate-50 p-3.5 rounded-2xl border border-slate-200">
                        <div>
                          <div className="font-bold text-slate-800">{d.docType}</div>
                          <div className="text-[10px] text-slate-400">{d.docName || 'Uploaded Document'}</div>
                        </div>
                        {d.fileUrl && (
                          <a href={d.fileUrl} target="_blank" rel="noreferrer" className="text-indigo-600 font-extrabold hover:underline">
                            View File
                          </a>
                        )}
                      </div>
                    )) : <p className="text-slate-400">No documents uploaded.</p>}
                  </div>
                )}

                {viewTab === 'materials' && (
                  <div className="space-y-3">
                    <h4 className="font-extrabold text-slate-800 text-xs flex items-center gap-2">
                      <Layers className="w-4 h-4 text-indigo-600" /> Raw Materials & Components Supplied by Vendor
                    </h4>
                    {viewVendor.materialsSupplied?.length ? (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {viewVendor.materialsSupplied.map((mItem, idx) => {
                          let matId = null;
                          let matObj = {};
                          let matName = 'Material';
                          let fastestDelivery = mItem?.fastestDeliveryPeriod || viewVendor.deliveryPeriod || 0;
                          let maxSupply = mItem?.maxStockSupply || 0;

                          if (typeof mItem === 'object' && mItem !== null) {
                            if (mItem.material) {
                              matId = typeof mItem.material === 'object' ? mItem.material._id : mItem.material;
                              matObj = typeof mItem.material === 'object' ? mItem.material : (allMaterials.find(m => m._id === matId) || {});
                              matName = mItem.materialName || matObj.name || 'Material';
                            } else {
                              matId = mItem._id;
                              matObj = mItem;
                              matName = mItem.name || 'Material';
                            }
                          } else if (typeof mItem === 'string') {
                            matId = mItem;
                            matObj = allMaterials.find(m => m._id === matId) || {};
                            matName = matObj.name || 'Material';
                          }

                          const matCode = matObj.code || 'MAT';
                          const matCategory = matObj.category || 'Raw Material';
                          const uom = matObj.uom || 'Units';

                          return (
                            <div key={idx} className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-2">
                              <div className="flex items-center justify-between">
                                <div>
                                  <p className="font-extrabold text-slate-900 text-xs">{matName}</p>
                                  <span className="text-[10px] font-mono text-indigo-600 font-bold">{matCode}</span>
                                </div>
                                <span className="px-2 py-0.5 bg-indigo-50 text-indigo-700 rounded text-[10px] font-bold border border-indigo-100">
                                  {matCategory.replace('_', ' ')}
                                </span>
                              </div>

                              <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-200/60 text-[11px] font-semibold text-slate-600">
                                <div className="bg-white p-2 rounded-xl border border-slate-100">
                                  <span className="text-[9px] text-slate-400 font-bold block">Fastest Delivery</span>
                                  <span className="text-indigo-600 font-extrabold">{fastestDelivery} Days</span>
                                </div>
                                <div className="bg-white p-2 rounded-xl border border-slate-100">
                                  <span className="text-[9px] text-slate-400 font-bold block">Max Supply Capacity</span>
                                  <span className="text-emerald-600 font-extrabold">{maxSupply ? `${maxSupply} ${uom}` : '—'}</span>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-slate-400 text-xs">No raw materials linked for this vendor.</p>
                    )}
                  </div>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Delete Confirmation Small Box Modal */}
      <AnimatePresence>
        {deleteConfirm.show && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[99999] bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              className="bg-white rounded-3xl p-6 max-w-sm w-full border border-slate-100 shadow-2xl space-y-4 text-center"
            >
              <div className="w-12 h-12 rounded-2xl bg-rose-50 text-rose-600 mx-auto flex items-center justify-center border border-rose-100">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <div>
                <h3 className="font-bold text-slate-900 text-base">Delete Vendor?</h3>
                <p className="text-xs font-semibold text-slate-500 mt-1">
                  Are you sure you want to delete this vendor? This action cannot be undone.
                </p>
              </div>
              <div className="flex items-center justify-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setDeleteConfirm({ show: false, id: null })}
                  className="px-4 py-2.5 border border-slate-200 rounded-2xl text-xs font-bold text-slate-600 hover:bg-slate-50 transition-all flex-1"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleDelete}
                  className="px-4 py-2.5 bg-rose-600 hover:bg-rose-700 text-white rounded-2xl text-xs font-extrabold shadow-lg shadow-rose-600/20 transition-all flex-1"
                >
                  Confirm Delete
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default Vendors;
