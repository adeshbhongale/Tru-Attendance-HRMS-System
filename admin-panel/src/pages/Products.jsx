import { AnimatePresence, motion } from 'framer-motion';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Edit2,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  Loader2,
  Package,
  RefreshCw,
  Save,
  Search,
  Trash2,
  X
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import api from '../api/axios';
import TallyProductSyncBox from '../components/TallyProductSyncBox';

const EMPTY_FORM_DATA = {
  name: '',
  category: '',
  subCategory: '',
  stockCategory: '',
  partNo: '',
  alias: '',
  uom: 'Nos',
  additionalUnits: '',
  denominator: 0,
  conversion: 0,
  gstApplicable: 'Applicable',
  hsnDetailsSource: '',
  hsnCode: '',
  hsnDescription: '',
  hsnSource: '',
  hsnApplicableFrom: '',
  hsnClassification: '',
  gstRateDetailsSource: '',
  taxabilityType: 'Taxable',
  gstRate: 0,
  cgstRate: 0,
  sgstRate: 0,
  igstRate: 0,
  cessRate: 0,
  cessValuationType: '',
  gstCalcType: '',
  gstSource: '',
  gstApplicableFrom: '',
  gstClassification: '',
  reverseChargeApplicable: false,
  ineligibleItc: false,
  isNonGstGoods: false,
  typeOfSupply: 'Goods',
  rateOfDuty: '',
  isBatchWise: false,
  trackMfgDate: false,
  useExpiryDates: false,
  autoFillQtyOutward: false,
  itemQty: '',
  openingQty: '',
  openingRate: '',
  openingRateUnit: '',
  openingValue: 0,
  closingStock: '',
  closingRate: '',
  closingRateUnit: '',
  closingValue: 0,
  costingMethod: '',
  valuationMethod: '',
  standardCost: '',
  standardPrice: '',
  mrpRate: '',
  mrpInclusiveOfTax: false,
  reorderLevel: '',
  minOrderQty: '',
  ignoreNegativeBalances: false,
  description: '',
  notes: '',
  imageUrl: '',
  images: []
};

const getProductPathSegments = (p) => {
  if (Array.isArray(p?.groupPath) && p.groupPath.length > 0) {
    const clean = p.groupPath.map((s) => String(s || '').trim()).filter(Boolean);
    if (clean.length > 0) return clean;
  }
  const cat = (p?.category || '').trim() || 'Uncategorized';
  const subs = (p?.subCategory || '').split('>').map((s) => s.trim()).filter(Boolean);
  return [cat, ...subs];
};

const Products = () => {
  const [treeSummary, setTreeSummary] = useState({
    totalProducts: 0,
    categories: [],
    subCategoriesByCategory: {},
    groups: [],
  });
  const [loadedFolders, setLoadedFolders] = useState({});
  const [loadingFolders, setLoadingFolders] = useState({});
  const [folderErrors, setFolderErrors] = useState({});
  const [searchResults, setSearchResults] = useState(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchReloadToken, setSearchReloadToken] = useState(0);
  const [expandingAll, setExpandingAll] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [uploadingMainImg, setUploadingMainImg] = useState(false);
  const [uploadingSupportImgs, setUploadingSupportImgs] = useState(false);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [editingProduct, setEditingProduct] = useState(null);
  const [saving, setSaving] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState({ show: false, id: null });
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [selectedSubCategory, setSelectedSubCategory] = useState('All');
  const [expandedNodes, setExpandedNodes] = useState(() => new Set());
  const [previewImageModal, setPreviewImageModal] = useState({ show: false, images: [], index: 0, title: '' });
  const [viewingProduct, setViewingProduct] = useState(null);
  const [deepSyncing, setDeepSyncing] = useState(false);
  const [showExportDropdown, setShowExportDropdown] = useState(false);
  const exportDropdownRef = useRef(null);
  const loadedFoldersRef = useRef({});
  const inFlightFoldersRef = useRef(new Set());
  const viewingReqIdRef = useRef(0);
  const editReqIdRef = useRef(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    loadedFoldersRef.current = loadedFolders;
  }, [loadedFolders]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const getSupportingImages = (prod) => {
    if (!prod) return [];
    const main = prod.imageUrl || '';
    const list = Array.isArray(prod.images) ? prod.images.filter(Boolean) : [];
    return main ? list.filter((img) => img !== main) : list;
  };

  const getProductImages = (prod) => {
    if (!prod) return [];
    const main = prod.imageUrl || '';
    const supporting = getSupportingImages(prod);
    return main ? [main, ...supporting] : supporting;
  };

  const openImagePreview = (imagesList, startIndex = 0, title = 'Product Images') => {
    const clean = (Array.isArray(imagesList) ? imagesList : [imagesList]).filter(Boolean);
    if (clean.length === 0) return;
    setPreviewImageModal({
      show: true,
      images: clean,
      index: Math.max(0, Math.min(startIndex, clean.length - 1)),
      title,
    });
  };

  const [formData, setFormData] = useState(EMPTY_FORM_DATA);

  const loadFolderItems = useCallback(async (pathKey, { force = false } = {}) => {
    if (!pathKey) return;
    if (!force && loadedFoldersRef.current[pathKey]) return;
    if (inFlightFoldersRef.current.has(pathKey)) return;

    inFlightFoldersRef.current.add(pathKey);
    if (isMountedRef.current) {
      setLoadingFolders((prev) => ({ ...prev, [pathKey]: true }));
      setFolderErrors((prev) => {
        if (!prev[pathKey]) return prev;
        const next = { ...prev };
        delete next[pathKey];
        return next;
      });
    }
    try {
      const res = await api.get(
        `/products?view=slim&exactPath=${encodeURIComponent(pathKey)}&limit=1000`
      );
      if (!isMountedRef.current) return;
      const items = Array.isArray(res.data?.data) ? res.data.data : [];
      setLoadedFolders((prev) => ({ ...prev, [pathKey]: items }));
    } catch (err) {
      if (isMountedRef.current) {
        setFolderErrors((prev) => ({
          ...prev,
          [pathKey]: err.response?.data?.message || 'Failed to load items',
        }));
        if (err.response?.status && err.response.status >= 500) {
          toast.error(err.response?.data?.message || `Failed to load ${pathKey}`);
        }
      }
    } finally {
      inFlightFoldersRef.current.delete(pathKey);
      if (isMountedRef.current) {
        setLoadingFolders((prev) => {
          if (!prev[pathKey]) return prev;
          const next = { ...prev };
          delete next[pathKey];
          return next;
        });
      }
    }
  }, []);

  const fetchTreeSummary = useCallback(async ({ resetLoaded = false } = {}) => {
    try {
      const res = await api.get('/products/tree-summary');
      if (!isMountedRef.current) return;
      const data = res.data || {};
      setTreeSummary({
        totalProducts: Number(data.totalProducts || 0),
        categories: Array.isArray(data.categories) ? data.categories : [],
        subCategoriesByCategory: data.subCategoriesByCategory || {},
        groups: Array.isArray(data.groups) ? data.groups : [],
      });
      if (resetLoaded) {
        loadedFoldersRef.current = {};
        setLoadedFolders({});
      }
    } catch (err) {
      if (!isMountedRef.current) return;
      if (err.response?.status && err.response.status >= 500) {
        toast.error(err.response?.data?.message || 'Failed to load products');
      }
    } finally {
      if (isMountedRef.current) setLoading(false);
    }
  }, []);

  const refreshCatalog = useCallback(async () => {
    const res = await api.get('/products/tree-summary').catch(() => null);
    if (!isMountedRef.current) return;
    let freshGroups = [];
    if (res?.data) {
      const data = res.data;
      freshGroups = Array.isArray(data.groups) ? data.groups : [];
      setTreeSummary({
        totalProducts: Number(data.totalProducts || 0),
        categories: Array.isArray(data.categories) ? data.categories : [],
        subCategoriesByCategory: data.subCategoriesByCategory || {},
        groups: freshGroups,
      });
    } else {
      await fetchTreeSummary({ resetLoaded: true });
    }
    loadedFoldersRef.current = {};
    setLoadedFolders({});
    setFolderErrors({});

    // Re-run active search if user is currently filtering by search query
    if (searchQuery.trim()) {
      setSearchReloadToken((t) => t + 1);
      return;
    }

    // Re-fetch only currently expanded folders that actually have direct items
    const directSet = new Set(freshGroups.filter((g) => Number(g.count || 0) > 0).map((g) => g.pathKey));
    const openDirectKeys = Array.from(expandedNodes).filter((k) => directSet.size === 0 || directSet.has(k));
    if (openDirectKeys.length > 0 && openDirectKeys.length <= 20) {
      openDirectKeys.forEach((k) => {
        loadFolderItems(k, { force: true });
      });
    }
  }, [fetchTreeSummary, expandedNodes, loadFolderItems, searchQuery]);

  // Initial ultra-fast tree summary load (~3 KB instead of 1.7 MB)
  useEffect(() => {
    let active = true;
    const loadInitial = async () => {
      try {
        const res = await api.get('/products/tree-summary');
        if (!active) return;
        const data = res.data || {};
        setTreeSummary({
          totalProducts: Number(data.totalProducts || 0),
          categories: Array.isArray(data.categories) ? data.categories : [],
          subCategoriesByCategory: data.subCategoriesByCategory || {},
          groups: Array.isArray(data.groups) ? data.groups : [],
        });
      } catch (err) {
        if (!active) return;
        if (err.response?.status && err.response.status >= 500) {
          toast.error(err.response?.data?.message || 'Failed to load products');
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    loadInitial();
    return () => {
      active = false;
    };
  }, []);

  // Debounced server-side search when user types in search bar
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) return;

    let active = true;
    const timer = setTimeout(async () => {
      if (!active) return;
      setSearchLoading(true);
      try {
        const params = new URLSearchParams({ view: 'slim', search: q, limit: '500' });
        if (selectedCategory !== 'All') params.set('category', selectedCategory);
        if (selectedSubCategory !== 'All') params.set('subCategory', selectedSubCategory);
        const res = await api.get(`/products?${params.toString()}`);
        if (!active) return;
        setSearchResults(Array.isArray(res.data?.data) ? res.data.data : []);
      } catch {
        if (active) setSearchResults([]);
      } finally {
        if (active) setSearchLoading(false);
      }
    }, 220);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [searchQuery, selectedCategory, selectedSubCategory, searchReloadToken]);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (exportDropdownRef.current && !exportDropdownRef.current.contains(e.target)) {
        setShowExportDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Open View modal immediately with slim row & hydrate full details in background
  const handleViewProduct = async (prod) => {
    if (!prod) return;
    setViewingProduct(prod);
    if (!prod._id) return;
    const reqId = ++viewingReqIdRef.current;
    try {
      const res = await api.get(`/products/${prod._id}`);
      if (!isMountedRef.current || reqId !== viewingReqIdRef.current) return;
      if (res.data?.data) {
        setViewingProduct(res.data.data);
      }
    } catch {
      // Keep slim row visible if full fetch fails
    }
  };

  const handleOpenModal = async (product = null) => {
    const reqId = ++editReqIdRef.current;
    if (product) {
      // Fetch full document before opening Edit modal so no non-slim field is ever overwritten with defaults
      let fullProduct = product;
      if (product._id) {
        try {
          const res = await api.get(`/products/${product._id}`);
          if (res.data?.data) fullProduct = res.data.data;
        } catch {
          // fallback to existing product object
        }
      }
      if (!isMountedRef.current || reqId !== editReqIdRef.current) return;
      setEditingProduct(fullProduct);
      setFormData({
        ...EMPTY_FORM_DATA,
        name: fullProduct.name || '',
        category: fullProduct.category || '',
        subCategory: fullProduct.subCategory || '',
        stockCategory: fullProduct.stockCategory || fullProduct.tallySync?.stockCategory || '',
        partNo: fullProduct.partNo || '',
        alias: fullProduct.alias || '',
        uom: fullProduct.uom || 'Nos',
        additionalUnits: fullProduct.additionalUnits || '',
        denominator: Number(fullProduct.denominator || 0),
        conversion: Number(fullProduct.conversion || 0),
        gstApplicable: fullProduct.gstApplicable || 'Applicable',
        hsnDetailsSource: fullProduct.hsnDetailsSource || '',
        hsnCode: fullProduct.hsnCode || '',
        hsnDescription: fullProduct.hsnDescription || '',
        hsnSource: fullProduct.hsnSource || '',
        hsnApplicableFrom: fullProduct.hsnApplicableFrom || '',
        hsnClassification: fullProduct.hsnClassification || '',
        gstRateDetailsSource: fullProduct.gstRateDetailsSource || '',
        taxabilityType: fullProduct.taxabilityType || '',
        gstRate: Number(fullProduct.gstRate || 0),
        cgstRate: Number(fullProduct.cgstRate || 0),
        sgstRate: Number(fullProduct.sgstRate || 0),
        igstRate: Number(fullProduct.igstRate || 0),
        cessRate: Number(fullProduct.cessRate || 0),
        cessValuationType: fullProduct.cessValuationType || '',
        gstCalcType: fullProduct.gstCalcType || '',
        gstSource: fullProduct.gstSource || '',
        gstApplicableFrom: fullProduct.gstApplicableFrom || '',
        gstClassification: fullProduct.gstClassification || '',
        reverseChargeApplicable: Boolean(fullProduct.reverseChargeApplicable),
        ineligibleItc: Boolean(fullProduct.ineligibleItc),
        isNonGstGoods: Boolean(fullProduct.isNonGstGoods),
        typeOfSupply: fullProduct.typeOfSupply || 'Goods',
        rateOfDuty: fullProduct.rateOfDuty || '',
        isBatchWise: Boolean(fullProduct.isBatchWise),
        trackMfgDate: Boolean(fullProduct.trackMfgDate),
        useExpiryDates: Boolean(fullProduct.useExpiryDates),
        autoFillQtyOutward: Boolean(fullProduct.autoFillQtyOutward),
        itemQty: fullProduct.itemQty || '',
        openingQty: fullProduct.openingQty || '',
        openingRate: fullProduct.openingRate || '',
        openingRateUnit: fullProduct.openingRateUnit || '',
        openingValue: Number(fullProduct.openingValue || 0),
        closingStock: fullProduct.closingStock || '',
        closingRate: fullProduct.closingRate || '',
        closingRateUnit: fullProduct.closingRateUnit || '',
        closingValue: Number(fullProduct.closingValue || 0),
        costingMethod: fullProduct.costingMethod || '',
        valuationMethod: fullProduct.valuationMethod || '',
        standardCost: fullProduct.standardCost || '',
        standardPrice: fullProduct.standardPrice || '',
        mrpRate: fullProduct.mrpRate || '',
        mrpInclusiveOfTax: Boolean(fullProduct.mrpInclusiveOfTax),
        reorderLevel: fullProduct.reorderLevel || '',
        minOrderQty: fullProduct.minOrderQty || '',
        ignoreNegativeBalances: Boolean(fullProduct.ignoreNegativeBalances),
        description: fullProduct.description || '',
        notes: fullProduct.notes || '',
        imageUrl: fullProduct.imageUrl || '',
        images: getSupportingImages(fullProduct)
      });
    } else {
      setEditingProduct(null);
      setFormData({
        ...EMPTY_FORM_DATA,
        category: selectedCategory !== 'All' ? selectedCategory : '',
        subCategory: selectedSubCategory !== 'All' ? selectedSubCategory : '',
      });
    }
    setShowModal(true);
  };

  const readImageAsDataUrl = (file) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const maxDim = 1200;
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            const scale = Math.min(maxDim / width, maxDim / height);
            width = Math.round(width * scale);
            height = Math.round(height * scale);
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);
          const mime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
          resolve(canvas.toDataURL(mime, 0.82));
        };
        img.onerror = () => resolve(reader.result);
        img.src = reader.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

  const uploadCompressedImageToCloudinary = async (file) => {
    const encoded = await readImageAsDataUrl(file);
    if (!encoded) return '';
    try {
      const res = await api.post('/products/upload-image', { image: encoded });
      if (res.data?.url) return res.data.url;
    } catch {
      // Safe fallback to compressed data URL if Cloudinary is unreachable
    }
    return encoded;
  };

  const handleMainImageChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !file.type.startsWith('image/')) return;
    try {
      setUploadingMainImg(true);
      const imageUrl = await uploadCompressedImageToCloudinary(file);
      setFormData((prev) => ({ ...prev, imageUrl: imageUrl || '' }));
    } catch {
      toast.error('Failed to process main image');
    } finally {
      setUploadingMainImg(false);
    }
  };

  const handleRemoveMainImage = () => {
    setFormData((prev) => ({ ...prev, imageUrl: '' }));
  };

  const handleSupportingImagesChange = async (e) => {
    const files = Array.from(e.target.files || []).filter((f) => f.type.startsWith('image/'));
    e.target.value = '';
    if (files.length === 0) return;

    try {
      setUploadingSupportImgs(true);
      const uploadedUrls = await Promise.all(files.map(uploadCompressedImageToCloudinary));
      setFormData((prev) => ({
        ...prev,
        images: [...(prev.images || []), ...uploadedUrls.filter(Boolean)],
      }));
    } catch {
      toast.error('Failed to process one or more supporting images');
    } finally {
      setUploadingSupportImgs(false);
    }
  };

  const handleRemoveSupportingImageAt = (index) => {
    setFormData((prev) => ({
      ...prev,
      images: (prev.images || []).filter((_, idx) => idx !== index),
    }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!formData.name.trim()) {
      toast.error('Product name is required');
      return;
    }

    const groupPath = [
      (formData.category || '').trim(),
      ...(formData.subCategory || '').split('>').map((s) => s.trim()),
    ].filter(Boolean);
    const fullGroupPath = groupPath.join(' > ');
    const mainImage = formData.imageUrl || '';
    const supportingImages = (Array.isArray(formData.images) ? formData.images : []).filter(
      (img) => img && img !== mainImage
    );
    const payload = {
      ...formData,
      imageUrl: mainImage,
      images: supportingImages,
      gstRate: Number(formData.gstRate || 0),
      cgstRate: Number(formData.cgstRate || 0),
      sgstRate: Number(formData.sgstRate || 0),
      igstRate: Number(formData.igstRate || 0),
      cessRate: Number(formData.cessRate || 0),
      denominator: Number(formData.denominator || 0),
      conversion: Number(formData.conversion || 0),
      openingValue: Number(formData.openingValue || 0),
      closingValue: Number(formData.closingValue || 0),
      groupPath,
      fullGroupPath
    };

    try {
      setSaving(true);
      if (editingProduct) {
        await api.put(`/products/${editingProduct._id}`, payload);
        toast.success('Product updated successfully');
      } else {
        await api.post('/products', payload);
        toast.success('Product created successfully');
      }
      setShowModal(false);
      await refreshCatalog();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to save product');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteConfirm.id) return;
    const deletedId = deleteConfirm.id;
    try {
      await api.delete(`/products/${deletedId}`);
      toast.success('Product deleted successfully');
      setDeleteConfirm({ show: false, id: null });
      if (viewingProduct?._id === deletedId) setViewingProduct(null);
      await refreshCatalog();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to delete product');
    }
  };

  const handleDeepSyncProduct = async (product) => {
    if (!product?._id) return;
    try {
      setDeepSyncing(true);
      const res = await api.post(`/products/${product._id}/tally-sync/deep`);
      const updated = res.data?.data;
      if (updated) {
        setViewingProduct(updated);
        const pKey = getProductPathSegments(updated).join(' > ');
        setLoadedFolders((prev) => {
          if (!prev[pKey]) return prev;
          return {
            ...prev,
            [pKey]: prev[pKey].map((p) => (p._id === updated._id ? updated : p)),
          };
        });
        setSearchResults((prev) =>
          Array.isArray(prev) ? prev.map((p) => (p._id === updated._id ? updated : p)) : prev
        );
      }
      toast.success('Refreshed live Tally fields for this product');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Unable to fetch live Tally details');
    } finally {
      setDeepSyncing(false);
    }
  };

  const totalProductsCount = treeSummary.totalProducts;

  // Dynamic Tally Stock Group categories & subcategories derived from lightweight tree-summary
  const categoryStats = useMemo(
    () => (treeSummary.categories || []).map((c) => [c.name, c.count]),
    [treeSummary.categories]
  );

  const subCategoriesForSelected = useMemo(() => {
    if (selectedCategory === 'All') return [];
    const list = treeSummary.subCategoriesByCategory?.[selectedCategory] || [];
    return list.map((s) => [s.name, s.count]);
  }, [treeSummary.subCategoriesByCategory, selectedCategory]);

  const isSearching = searchQuery.trim().length > 0;

  // Build recursive multi-level Stock Group tree from lightweight summary (instant!) OR from search results
  const { catalogTree, allTreeKeys, directCountByPath } = useMemo(() => {
    const rootMap = new Map();
    const allKeys = [];
    const directMap = new Map();

    if (isSearching) {
      for (const p of searchResults || []) {
        const segments = getProductPathSegments(p);
        let currentMap = rootMap;
        let pathKey = '';
        let targetNode = null;

        segments.forEach((seg, depth) => {
          pathKey = pathKey ? `${pathKey} > ${seg}` : seg;
          if (!currentMap.has(seg)) {
            currentMap.set(seg, {
              name: seg,
              pathKey,
              depth,
              directCount: 0,
              directItems: [],
              childMap: new Map(),
            });
          }
          targetNode = currentMap.get(seg);
          currentMap = targetNode.childMap;
        });

        if (targetNode) {
          targetNode.directItems.push(p);
          targetNode.directCount += 1;
        }
      }
    } else {
      for (const g of treeSummary.groups || []) {
        const segments = Array.isArray(g.segments) && g.segments.length > 0 ? g.segments : ['Uncategorized'];
        const topCat = segments[0] || 'Uncategorized';
        const subPath = segments.slice(1).join(' > ');

        if (selectedCategory !== 'All' && topCat !== selectedCategory) continue;
        if (selectedSubCategory !== 'All' && subPath !== selectedSubCategory) continue;

        let currentMap = rootMap;
        let pathKey = '';
        let targetNode = null;

        segments.forEach((seg, depth) => {
          pathKey = pathKey ? `${pathKey} > ${seg}` : seg;
          if (!currentMap.has(seg)) {
            currentMap.set(seg, {
              name: seg,
              pathKey,
              depth,
              directCount: 0,
              directItems: null,
              childMap: new Map(),
            });
          }
          targetNode = currentMap.get(seg);
          currentMap = targetNode.childMap;
        });

        if (targetNode) {
          targetNode.directCount += Number(g.count || 0);
        }
      }
    }

    const finalize = (map) => {
      return Array.from(map.values())
        .map((node) => {
          allKeys.push(node.pathKey);
          directMap.set(node.pathKey, node.directCount);
          const children = finalize(node.childMap);
          const childTotal = children.reduce((acc, c) => acc + c.total, 0);
          const loaded = isSearching ? node.directItems : loadedFolders[node.pathKey] || null;
          const directItems = Array.isArray(loaded)
            ? [...loaded].sort((a, b) =>
                String(a?.name || '').localeCompare(String(b?.name || ''), undefined, { sensitivity: 'base' })
              )
            : null;
          return {
            name: node.name,
            pathKey: node.pathKey,
            depth: node.depth,
            directCount: node.directCount,
            directItems,
            children,
            total: node.directCount + childTotal,
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    };

    return { catalogTree: finalize(rootMap), allTreeKeys: allKeys, directCountByPath: directMap };
  }, [isSearching, searchResults, treeSummary.groups, selectedCategory, selectedSubCategory, loadedFolders]);

  const toggleNode = (pathKey) => {
    const willOpen = !expandedNodes.has(pathKey);
    setExpandedNodes((prev) => {
      const next = new Set(prev);
      if (next.has(pathKey)) next.delete(pathKey);
      else next.add(pathKey);
      return next;
    });
    if (willOpen && !isSearching && (directCountByPath.get(pathKey) || 0) > 0) {
      loadFolderItems(pathKey);
    }
  };

  const expandAll = async () => {
    setExpandedNodes(new Set(allTreeKeys));
    if (isSearching) return;

    const missingKeys = allTreeKeys.filter(
      (k) => (directCountByPath.get(k) || 0) > 0 && !loadedFoldersRef.current[k]
    );
    if (missingKeys.length === 0) return;

    try {
      setExpandingAll(true);
      const params = new URLSearchParams({ view: 'slim', limit: '5000' });
      if (selectedCategory !== 'All') params.set('category', selectedCategory);
      if (selectedSubCategory !== 'All') params.set('subCategory', selectedSubCategory);
      const res = await api.get(`/products?${params.toString()}`);
      if (!isMountedRef.current) return;
      const items = Array.isArray(res.data?.data) ? res.data.data : [];
      const bucketed = {};
      missingKeys.forEach((k) => {
        bucketed[k] = [];
      });
      items.forEach((p) => {
        const pKey = getProductPathSegments(p).join(' > ');
        if (!bucketed[pKey]) bucketed[pKey] = [];
        bucketed[pKey].push(p);
      });
      setLoadedFolders((prev) => ({ ...prev, ...bucketed }));
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to expand all categories');
    } finally {
      if (isMountedRef.current) setExpandingAll(false);
    }
  };

  const collapseAll = () => {
    setExpandedNodes(new Set());
  };

  const fetchProductsForExport = async () => {
    const params = new URLSearchParams({ view: 'export', limit: '5000' });
    if (selectedCategory !== 'All') params.set('category', selectedCategory);
    if (selectedSubCategory !== 'All') params.set('subCategory', selectedSubCategory);
    if (searchQuery.trim()) params.set('search', searchQuery.trim());
    const res = await api.get(`/products?${params.toString()}`);
    return Array.isArray(res.data?.data) ? res.data.data : [];
  };

  // Export Products to PDF (Tally fields)
  const exportProductsToPDF = async () => {
    try {
      setExporting(true);
      const list = await fetchProductsForExport();
      if (list.length === 0) {
        toast.error('No products to export');
        return;
      }
      const sorted = [...list].sort((a, b) => {
        const catCmp = String(a.category || '').localeCompare(String(b.category || ''), undefined, { sensitivity: 'base' });
        if (catCmp !== 0) return catCmp;
        const subCmp = String(a.subCategory || '').localeCompare(String(b.subCategory || ''), undefined, { sensitivity: 'base' });
        if (subCmp !== 0) return subCmp;
        return String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' });
      });

      const doc = new jsPDF('l', 'mm', 'a4');
      doc.setFontSize(16);
      doc.setTextColor(79, 70, 229);
      doc.text('Product Master (Tally Catalog)', 14, 16);

      doc.setFontSize(9);
      doc.setTextColor(100, 116, 139);
      const scopeLabel = selectedCategory !== 'All'
        ? `${selectedCategory}${selectedSubCategory !== 'All' ? ` > ${selectedSubCategory}` : ''}`
        : 'All Categories';
      doc.text(`Generated on: ${new Date().toLocaleString()} • Scope: ${scopeLabel} • Total Products: ${sorted.length}`, 14, 22);

      const headers = [[
        'Product Name',
        'Category',
        'Subcategory',
        'Part No.',
        'Alias',
        'Unit',
        'HSN / SAC',
        'GST %',
        'Taxability',
        'Supply',
        'Batch',
        'Opening Qty',
        'Opening Rate',
        'Opening Val.'
      ]];

      const body = sorted.map((p) => [
        p.name || '—',
        p.category || 'Uncategorized',
        p.subCategory || '—',
        p.partNo || '—',
        p.alias || '—',
        p.uom || 'Nos',
        p.hsnCode || '—',
        `${Number(p.gstRate || 0)}%`,
        p.taxabilityType || '—',
        p.typeOfSupply || 'Goods',
        p.isBatchWise ? 'Yes' : 'No',
        p.openingQty || '—',
        p.openingRate || '—',
        Number(p.openingValue || 0).toFixed(2),
      ]);

      autoTable(doc, {
        head: headers,
        body,
        startY: 27,
        theme: 'grid',
        headStyles: { fillColor: [79, 70, 229], textColor: [255, 255, 255], fontSize: 7, fontStyle: 'bold' },
        bodyStyles: { fontSize: 6.5, textColor: [51, 65, 85] },
        alternateRowStyles: { fillColor: [248, 250, 252] },
      });

      doc.save(`Product_Master_Tally_${new Date().toISOString().slice(0, 10)}.pdf`);
      toast.success('Product PDF report downloaded!');
      setShowExportDropdown(false);
    } catch {
      toast.error('Failed to export PDF report');
    } finally {
      setExporting(false);
    }
  };

  // Export Products to Excel (.xlsx — Tally fields)
  const exportProductsToExcel = async () => {
    try {
      setExporting(true);
      const list = await fetchProductsForExport();
      if (list.length === 0) {
        toast.error('No products to export');
        return;
      }
      const sorted = [...list].sort((a, b) => {
        const catCmp = String(a.category || '').localeCompare(String(b.category || ''), undefined, { sensitivity: 'base' });
        if (catCmp !== 0) return catCmp;
        const subCmp = String(a.subCategory || '').localeCompare(String(b.subCategory || ''), undefined, { sensitivity: 'base' });
        if (subCmp !== 0) return subCmp;
        return String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' });
      });

      const rows = sorted.map((p) => ({
        'Product Name': p.name || '',
        'Category': p.category || 'Uncategorized',
        'Subcategory': p.subCategory || '',
        'Part No.': p.partNo || '',
        'Alias': p.alias || '',
        'Unit (UOM)': p.uom || 'Nos',
        'Alternate Units': p.additionalUnits || '',
        'GST Applicability': p.gstApplicable || 'Applicable',
        'HSN / SAC': p.hsnCode || '',
        'HSN Description': p.hsnDescription || '',
        'HSN Source': p.hsnSource || '',
        'Taxability Type': p.taxabilityType || '',
        'GST Rate (%)': Number(p.gstRate || 0),
        'CGST (%)': Number(p.cgstRate || 0),
        'SGST (%)': Number(p.sgstRate || 0),
        'IGST (%)': Number(p.igstRate || 0),
        'Cess (%)': Number(p.cessRate || 0),
        'Type of Supply': p.typeOfSupply || 'Goods',
        'Rate of Duty': p.rateOfDuty || '',
        'Maintain in Batches': p.isBatchWise ? 'Yes' : 'No',
        'Track Mfg Date': p.trackMfgDate ? 'Yes' : 'No',
        'Use Expiry Dates': p.useExpiryDates ? 'Yes' : 'No',
        'Opening Qty': p.openingQty || '',
        'Opening Rate': p.openingRate || '',
        'Opening Value': Number(p.openingValue || 0),
        'Costing Method': p.costingMethod || '',
        'Valuation Method': p.valuationMethod || '',
      }));

      const ws = XLSX.utils.json_to_sheet(rows);
      ws['!cols'] = [
        { wch: 34 }, { wch: 20 }, { wch: 26 }, { wch: 14 }, { wch: 18 }, { wch: 10 },
        { wch: 14 }, { wch: 16 }, { wch: 12 }, { wch: 22 }, { wch: 16 }, { wch: 14 },
        { wch: 12 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 14 },
        { wch: 12 }, { wch: 16 }, { wch: 14 }, { wch: 14 }, { wch: 16 }, { wch: 16 },
        { wch: 14 }, { wch: 14 }, { wch: 14 },
      ];
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Products');
      XLSX.writeFile(wb, `Product_Master_Tally_${new Date().toISOString().slice(0, 10)}.xlsx`);
      toast.success('Product Excel report downloaded!');
      setShowExportDropdown(false);
    } catch {
      toast.error('Failed to export Excel report');
    } finally {
      setExporting(false);
    }
  };

  const renderProductTable = (items) => (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="bg-slate-50/80 border-y border-slate-100 text-slate-500 font-semibold">
          <tr>
            <th className="py-2.5 px-4 w-14">Image</th>
            <th className="py-2.5 px-4">Product Name & Batch</th>
            <th className="py-2.5 px-4">Part No / Alias</th>
            <th className="py-2.5 px-4">HSN & GST Details</th>
            <th className="py-2.5 px-4">Unit / Opening & Closing</th>
            <th className="py-2.5 px-4 text-right">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 font-medium text-slate-700">
          {items.map((prod) => {
            const allImages = getProductImages(prod);
            const supportingCount = getSupportingImages(prod).length;
            const profileImg = prod.imageUrl || allImages[0] || '';
            return (
            <tr
              key={prod._id}
              onClick={() => handleViewProduct(prod)}
              className="hover:bg-indigo-50/40 cursor-pointer transition-colors"
            >
              <td className="py-2.5 px-4">
                <div
                  onClick={(e) => {
                    if (allImages.length > 0) {
                      e.stopPropagation();
                      openImagePreview(allImages, 0, prod.name);
                    }
                  }}
                  className={`relative w-10 h-10 rounded-lg border border-slate-200 bg-slate-100 flex items-center justify-center overflow-hidden ${profileImg ? 'cursor-pointer hover:ring-2 hover:ring-indigo-500/50 transition-all' : ''}`}
                  title={allImages.length > 0 ? `Click to preview (${allImages.length} ${allImages.length === 1 ? 'photo' : 'photos'})` : 'No main image'}
                >
                  {profileImg ? (
                    <>
                      <img src={profileImg} alt={prod.name} className="w-full h-full object-cover" />
                      {supportingCount > 0 && (
                        <span className="absolute bottom-0 right-0 px-1 bg-slate-900/80 text-white text-[9px] font-bold rounded-tl-md leading-tight">
                          +{supportingCount}
                        </span>
                      )}
                    </>
                  ) : (
                    <ImageIcon size={16} className="text-slate-400" />
                  )}
                </div>
              </td>
              <td className="py-2.5 px-4">
                <div className="font-extrabold text-slate-900">{prod.name}</div>
                <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                  {prod.typeOfSupply && (
                    <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-slate-100 text-slate-600">
                      {prod.typeOfSupply}
                    </span>
                  )}
                  {prod.isBatchWise && (
                    <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-cyan-50 text-cyan-700 border border-cyan-100">
                      Batch
                    </span>
                  )}
                  {prod.trackMfgDate && (
                    <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-purple-50 text-purple-700 border border-purple-100">
                      Mfg Date
                    </span>
                  )}
                  {prod.useExpiryDates && (
                    <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-50 text-amber-700 border border-amber-100">
                      Expiry
                    </span>
                  )}
                  {prod.autoFillQtyOutward && (
                    <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-100">
                      Auto Fill{prod.itemQty ? `: ${prod.itemQty}` : ''}
                    </span>
                  )}
                </div>
                {prod.description && (
                  <div className="text-[11px] text-slate-400 max-w-[260px] truncate mt-0.5">{prod.description}</div>
                )}
              </td>
              <td className="py-2.5 px-4">
                <div className="text-[11px] font-mono font-bold text-slate-800">{prod.partNo || '—'}</div>
                {prod.alias && (
                  <div className="text-[10px] text-slate-400 font-semibold">Alias: {prod.alias}</div>
                )}
              </td>
              <td className="py-2.5 px-4">
                <div className="flex items-center gap-1.5 flex-wrap">
                  {prod.hsnCode ? (
                    <span className="font-mono text-[11px] font-bold text-slate-800">HSN {prod.hsnCode}</span>
                  ) : (
                    <span className="text-[11px] text-slate-400">No HSN</span>
                  )}
                  {Number(prod.gstRate) > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-100 text-[10px] font-bold">
                      {prod.gstRate}%
                    </span>
                  )}
                  {prod.taxabilityType && (
                    <span className="text-[10px] font-semibold text-slate-500">{prod.taxabilityType}</span>
                  )}
                </div>
                {(prod.hsnDescription || prod.gstSource || prod.hsnSource) && (
                  <div className="text-[10px] text-slate-400 font-semibold mt-0.5">
                    {prod.hsnDescription ? prod.hsnDescription : ''}
                    {prod.hsnDescription && (prod.gstSource || prod.hsnSource) ? ' • ' : ''}
                    {(prod.gstSource || prod.hsnSource) ? `Src: ${prod.gstSource || prod.hsnSource}` : ''}
                  </div>
                )}
              </td>
              <td className="py-2.5 px-4">
                <div className="text-xs font-bold text-slate-800">
                  {prod.uom || 'Nos'}
                  {prod.additionalUnits ? <span className="text-[10px] font-semibold text-slate-400"> / {prod.additionalUnits}</span> : null}
                </div>
                {prod.openingQty && (
                  <div className="text-[10px] font-semibold text-slate-500">
                    Open: {prod.openingQty}
                    {prod.openingRate ? ` @ ${prod.openingRate}` : ''}
                    {Number(prod.openingValue) > 0 ? ` (${Number(prod.openingValue).toFixed(2)})` : ''}
                  </div>
                )}
                {prod.closingStock && (
                  <div className="text-[10px] font-semibold text-emerald-700">
                    Close: {prod.closingStock}
                    {prod.closingRate ? ` @ ${prod.closingRate}` : ''}
                    {Number(prod.closingValue) > 0 ? ` (${Number(prod.closingValue).toFixed(2)})` : ''}
                  </div>
                )}
              </td>
              <td
                className="py-2.5 px-4 text-right space-x-1 whitespace-nowrap"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  onClick={() => handleOpenModal(prod)}
                  title="Edit Product"
                  className="p-1.5 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors"
                >
                  <Edit2 size={15} />
                </button>
                <button
                  type="button"
                  onClick={() => setDeleteConfirm({ show: true, id: prod._id })}
                  title="Delete Product"
                  className="p-1.5 text-slate-500 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
                >
                  <Trash2 size={15} />
                </button>
              </td>
            </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  const renderTreeNode = (node) => {
    const isOpen = isSearching || expandedNodes.has(node.pathKey);
    const depth = node.depth;
    const isRoot = depth === 0;
    const parentBreadcrumb = node.pathKey.includes(' > ')
      ? node.pathKey.slice(0, node.pathKey.lastIndexOf(' > '))
      : '';

    // Rounded cards with full borders on all sides & distinct color per hierarchy level
    const levelStyle =
      depth === 0
        ? {
            wrapper: isOpen
              ? 'bg-white rounded-2xl border-2 border-indigo-200 shadow-xs overflow-hidden'
              : 'bg-white rounded-2xl border border-indigo-200/90 border-l-4 border-l-indigo-600 shadow-2xs overflow-hidden',
            header: isOpen
              ? 'bg-gradient-to-r from-indigo-600 to-indigo-700 text-white px-5 py-3 hover:from-indigo-700 hover:to-indigo-800'
              : 'bg-indigo-50/75 text-indigo-950 px-5 py-3 hover:bg-indigo-100/80',
            iconBox: isOpen ? 'bg-white/15 text-white' : 'bg-indigo-600 text-white',
            tagLabel: 'Main Category',
            tagClass: isOpen
              ? 'bg-white/20 text-white border border-white/25'
              : 'bg-indigo-100 text-indigo-700 border border-indigo-200',
            titleClass: isOpen ? 'text-sm font-extrabold text-white' : 'text-sm font-extrabold text-indigo-950',
            itemPill: isOpen
              ? 'bg-white text-indigo-700 border border-white/40'
              : 'bg-white text-indigo-700 border border-indigo-200',
            subPill: isOpen
              ? 'bg-indigo-500/70 text-indigo-50 border border-white/20'
              : 'bg-indigo-100/80 text-indigo-700 border border-indigo-200/70',
            chevronClass: isOpen ? 'text-white/90' : 'text-indigo-500',
            bodyClass: 'p-3.5 space-y-2.5 bg-slate-50/75 border-t border-indigo-100',
          }
        : depth === 1
          ? {
              wrapper:
                'bg-white rounded-xl border border-orange-200/90 border-l-4 border-l-orange-400 shadow-2xs overflow-hidden',
              header: isOpen
                ? 'bg-orange-100/80 text-orange-950 px-4 py-2.5 hover:bg-orange-100'
                : 'bg-orange-50/75 text-orange-950 px-4 py-2.5 hover:bg-orange-100/70',
              iconBox: 'bg-orange-500 text-white',
              tagLabel: 'Subcategory',
              tagClass: 'bg-orange-500 text-white',
              titleClass: 'text-xs sm:text-[13px] font-extrabold text-orange-950',
              itemPill: 'bg-white text-orange-800 border border-orange-200',
              subPill: 'bg-orange-100/90 text-orange-900 border border-orange-200/90',
              chevronClass: 'text-orange-500',
              bodyClass: 'p-3 space-y-2.5 bg-orange-50/25 border-t border-orange-100',
            }
          : depth === 2
            ? {
                wrapper:
                  'bg-white rounded-xl border border-sky-200 border-l-4 border-l-sky-500 overflow-hidden',
                header: isOpen
                  ? 'bg-sky-100/80 text-sky-950 px-4 py-2.5 hover:bg-sky-100'
                  : 'bg-sky-50/70 text-sky-950 px-4 py-2.5 hover:bg-sky-100/70',
                iconBox: 'bg-sky-500 text-white',
                tagLabel: 'Sub-Group',
                tagClass: 'bg-sky-500 text-white',
                titleClass: 'text-xs font-extrabold text-sky-950',
                itemPill: 'bg-white text-sky-800 border border-sky-200',
                subPill: 'bg-sky-200/70 text-sky-900 border border-sky-300/60',
                chevronClass: 'text-sky-600',
                bodyClass: 'p-2.5 space-y-2 bg-sky-50/20 border-t border-sky-100',
              }
            : {
                wrapper:
                  'bg-white rounded-xl border border-emerald-200 border-l-4 border-l-emerald-500 overflow-hidden',
                header: 'bg-emerald-50/80 text-emerald-950 px-4 py-2.5 hover:bg-emerald-100/70',
                iconBox: 'bg-emerald-600 text-white',
                tagLabel: `Level ${depth}`,
                tagClass: 'bg-emerald-600 text-white',
                titleClass: 'text-xs font-extrabold text-emerald-950',
                itemPill: 'bg-white text-emerald-800 border border-emerald-200',
                subPill: 'bg-emerald-100 text-emerald-800 border border-emerald-200',
                chevronClass: 'text-emerald-600',
                bodyClass: 'p-2.5 space-y-2 bg-emerald-50/20 border-t border-emerald-100',
              };

    return (
      <div key={node.pathKey} className={levelStyle.wrapper}>
        <button
          type="button"
          onClick={() => toggleNode(node.pathKey)}
          className={`w-full flex items-center justify-between gap-3 text-left transition-colors ${levelStyle.header}`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <span className={`p-1.5 rounded-md shrink-0 ${levelStyle.iconBox}`}>
              {isRoot ? (
                isOpen ? <FolderOpen size={15} /> : <Folder size={15} />
              ) : (
                <Layers size={13} />
              )}
            </span>
            <div className="min-w-0">
              {parentBreadcrumb && (
                <div className="text-[10px] font-medium text-slate-400 truncate">
                  {parentBreadcrumb} ›
                </div>
              )}
              <div className="flex items-center gap-2 flex-wrap">
                <span className={levelStyle.titleClass}>{node.name}</span>
                <span
                  className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wide ${levelStyle.tagClass}`}
                >
                  {levelStyle.tagLabel}
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${levelStyle.itemPill}`}
                >
                  {node.total} {node.total === 1 ? 'item' : 'items'}
                </span>
                {node.children.length > 0 && (
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${levelStyle.subPill}`}
                  >
                    {node.children.length} {node.children.length === 1 ? 'subgroup' : 'subgroups'}
                  </span>
                )}
              </div>
            </div>
          </div>
          <span className={`shrink-0 ${levelStyle.chevronClass}`}>
            {isOpen ? <ChevronDown size={isRoot ? 17 : 15} /> : <ChevronRight size={isRoot ? 17 : 15} />}
          </span>
        </button>

        {isOpen && (
          <div className={levelStyle.bodyClass}>
            {node.children.map((child) => renderTreeNode(child))}
            {node.directCount > 0 && (
              <div className="bg-white rounded-xl border border-slate-200/90 overflow-hidden shadow-2xs">
                {node.children.length > 0 && (
                  <div className="px-4 py-2 bg-slate-100/90 text-[10px] font-extrabold text-slate-600 uppercase tracking-wider border-b border-slate-200 flex items-center justify-between gap-2">
                    <span>Direct Items in {node.name}</span>
                    <span className="px-2 py-0.5 rounded-full bg-white text-slate-700 border border-slate-200">
                      {node.directCount} {node.directCount === 1 ? 'item' : 'items'}
                    </span>
                  </div>
                )}
                {folderErrors[node.pathKey] ? (
                  <div className="py-8 flex flex-col items-center justify-center gap-2 text-xs font-semibold text-rose-600">
                    <span>{folderErrors[node.pathKey]}</span>
                    <button
                      type="button"
                      onClick={() => loadFolderItems(node.pathKey, { force: true })}
                      className="px-3 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 font-bold text-[11px]"
                    >
                      Retry
                    </button>
                  </div>
                ) : loadingFolders[node.pathKey] || node.directItems === null ? (
                  <div className="py-8 flex items-center justify-center gap-2 text-xs font-semibold text-slate-400">
                    <Loader2 size={16} className="animate-spin text-indigo-600" />
                    <span>Loading {node.directCount} {node.directCount === 1 ? 'item' : 'items'}...</span>
                  </div>
                ) : (
                  renderProductTable(node.directItems)
                )}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="p-4 md:p-6 space-y-5 bg-slate-50/70 min-h-screen">
      {/* Curved Header Box with Stats & Export Report Dropdown */}
      <header className="px-6 py-4 bg-white rounded-2xl border border-slate-200 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-10 h-10 bg-indigo-600 text-white rounded-xl flex items-center justify-center shrink-0 shadow-xs">
            <Package size={20} />
          </div>
          <div>
            <h1 className="text-lg font-bold text-slate-900 leading-tight">Product Master</h1>
            <p className="text-xs text-slate-500">
              Unified Tally-synced catalog for Printers, Spares, Consumables, Services & Assets
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 flex-wrap shrink-0">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-50 text-indigo-700 border border-indigo-100 text-xs font-bold">
              <Package size={13} />
              {totalProductsCount} Products
            </span>
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-sky-50 text-sky-700 border border-sky-100 text-xs font-bold">
              <Layers size={13} />
              {categoryStats.length} Categories
            </span>
          </div>

          {/* Export Dropdown (PDF & Excel) */}
          <div className="relative" ref={exportDropdownRef}>
            <button
              type="button"
              disabled={exporting}
              onClick={() => setShowExportDropdown(!showExportDropdown)}
              className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs rounded-xl transition-colors shadow-xs whitespace-nowrap disabled:opacity-60"
            >
              {exporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              <span>{exporting ? 'Exporting...' : 'Export Report'}</span>
            </button>
            {showExportDropdown && (
              <div className="absolute right-0 mt-1.5 w-48 bg-white border border-slate-200 rounded-xl shadow-xl z-30 py-1.5 text-xs font-semibold text-slate-700">
                <button
                  type="button"
                  onClick={() => { setShowExportDropdown(false); exportProductsToPDF(); }}
                  className="w-full text-left px-3.5 py-2 hover:bg-indigo-50 hover:text-indigo-700 flex items-center gap-2"
                >
                  <FileText className="w-4 h-4 text-rose-500" /> Export as PDF
                </button>
                <button
                  type="button"
                  onClick={() => { setShowExportDropdown(false); exportProductsToExcel(); }}
                  className="w-full text-left px-3.5 py-2 hover:bg-emerald-50 hover:text-emerald-700 flex items-center gap-2"
                >
                  <FileSpreadsheet className="w-4 h-4 text-emerald-600" /> Export as Excel (.xlsx)
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Curved Tally Sync Card */}
      <TallyProductSyncBox erpCount={totalProductsCount} onSynced={refreshCatalog} />

      {/* Curved Split Workspace: Category Sidebar + Rounded Category/Subcategory Catalog */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden flex flex-col lg:flex-row min-w-0">
        {/* Left Category Navigation Sidebar (Desktop) */}
        <aside className="hidden lg:flex lg:flex-col w-64 shrink-0 border-r border-slate-200 bg-slate-50/60">
          <div className="px-4 py-3 border-b border-slate-200/80 flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Categories
            </span>
            <span className="text-[11px] font-semibold text-slate-400">
              {categoryStats.length}
            </span>
          </div>
          <nav className="flex-1 overflow-y-auto py-2 px-2 space-y-0.5">
            <button
              type="button"
              onClick={() => {
                setSelectedCategory('All');
                setSelectedSubCategory('All');
              }}
              className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-semibold transition-colors ${
                selectedCategory === 'All'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-700 hover:bg-slate-200/60'
              }`}
            >
              <span className="truncate">All Products</span>
              <span
                className={`text-[11px] font-bold px-1.5 py-0.5 rounded-md ${
                  selectedCategory === 'All'
                    ? 'bg-white/20 text-white'
                    : 'text-slate-500 bg-slate-200/70'
                }`}
              >
                {totalProductsCount}
              </span>
            </button>
            {categoryStats.map(([cat, count]) => (
              <button
                key={cat}
                type="button"
                onClick={() => {
                  setSelectedCategory(cat);
                  setSelectedSubCategory('All');
                  setExpandedNodes(new Set([cat]));
                  if (!isSearching) {
                    const directCount = (treeSummary.groups || []).find((g) => g.pathKey === cat)?.count || 0;
                    if (directCount > 0) loadFolderItems(cat);
                  }
                }}
                className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs font-semibold transition-colors text-left ${
                  selectedCategory === cat
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-700 hover:bg-slate-200/60'
                }`}
              >
                <span className="truncate">{cat}</span>
                <span
                  className={`text-[11px] font-bold px-1.5 py-0.5 rounded-md shrink-0 ${
                    selectedCategory === cat
                      ? 'bg-white/20 text-white'
                      : 'text-slate-500 bg-slate-200/70'
                  }`}
                >
                  {count}
                </span>
              </button>
            ))}
          </nav>
        </aside>

        {/* Right Main Catalog Workspace */}
        <main className="flex-1 min-w-0 flex flex-col bg-white">
          {/* Clean Integrated Search & Filter Toolbar */}
          <div className="px-6 py-3 border-b border-slate-200 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2 flex-1 min-w-0">
              {/* Mobile Category Selector */}
              <select
                value={selectedCategory}
                onChange={(e) => {
                  const val = e.target.value;
                  setSelectedCategory(val);
                  setSelectedSubCategory('All');
                  if (val !== 'All') {
                    setExpandedNodes(new Set([val]));
                    if (!isSearching) {
                      const directCount = (treeSummary.groups || []).find((g) => g.pathKey === val)?.count || 0;
                      if (directCount > 0) loadFolderItems(val);
                    }
                  }
                }}
                className="lg:hidden px-3 py-2 bg-slate-50 border border-slate-300/80 rounded-lg text-xs font-semibold text-slate-700 focus:outline-none"
              >
                <option value="All">All Categories ({totalProductsCount})</option>
                {categoryStats.map(([cat, count]) => (
                  <option key={cat} value={cat}>
                    {cat} ({count})
                  </option>
                ))}
              </select>

              <div className="relative flex-1 max-w-lg">
                <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  placeholder="Search product name, category, subcategory, part no, HSN..."
                  value={searchQuery}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSearchQuery(val);
                    if (val.trim()) {
                      setSearchLoading(true);
                    } else {
                      setSearchResults(null);
                      setSearchLoading(false);
                    }
                  }}
                  className="w-full pl-9 pr-4 py-2 bg-slate-50 border border-slate-300/80 rounded-lg text-xs text-slate-800 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400"
                />
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap shrink-0">
              {subCategoriesForSelected.length > 0 && (
                <select
                  value={selectedSubCategory}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSelectedSubCategory(val);
                    if (val !== 'All') {
                      const keys = [selectedCategory];
                      let cur = selectedCategory;
                      val.split('>').map((s) => s.trim()).filter(Boolean).forEach((seg) => {
                        cur = `${cur} > ${seg}`;
                        keys.push(cur);
                      });
                      setExpandedNodes(new Set(keys));
                      if (!isSearching) {
                        loadFolderItems(cur);
                      }
                    }
                  }}
                  className="px-3 py-2 bg-slate-50 border border-slate-300/80 rounded-lg text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                >
                  <option value="All">All Subcategories in {selectedCategory}</option>
                  {subCategoriesForSelected.map(([sub, count]) => (
                    <option key={sub} value={sub}>
                      {sub} ({count})
                    </option>
                  ))}
                </select>
              )}

              <button
                type="button"
                disabled={expandingAll}
                onClick={expandAll}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-slate-600 hover:text-indigo-700 hover:bg-indigo-50 rounded-lg text-xs font-semibold transition-colors disabled:opacity-60"
              >
                {expandingAll && <Loader2 size={12} className="animate-spin" />}
                Expand All
              </button>
              <button
                type="button"
                onClick={collapseAll}
                className="px-3 py-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg text-xs font-semibold transition-colors"
              >
                Collapse All
              </button>
            </div>
          </div>

          {/* Rounded Multi-Level Category & Subcategory Catalog */}
          <div className="flex-1 p-4 md:p-5 space-y-3 bg-slate-50/40">
            {loading || (isSearching && searchLoading) ? (
              <div className="bg-white rounded-2xl border border-slate-200 py-16 text-center text-slate-400 flex items-center justify-center gap-2">
                <Loader2 size={20} className="animate-spin text-indigo-600" />
                <span className="text-xs font-semibold">
                  {isSearching ? 'Searching products...' : 'Loading products catalog...'}
                </span>
              </div>
            ) : catalogTree.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 py-16 text-center text-slate-400 text-xs font-semibold">
                No products found matching your filters.
              </div>
            ) : (
              catalogTree.map((rootNode) => renderTreeNode(rootNode))
            )}
          </div>
        </main>
      </div>

      {/* Add / Edit Modal */}
      <AnimatePresence>
        {showModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-3xl w-full max-h-[90vh] flex flex-col overflow-hidden"
            >
              <div className="p-5 border-b border-slate-100 flex items-center justify-between bg-slate-50 shrink-0">
                <h3 className="font-bold text-slate-800 text-sm">{editingProduct ? 'Edit Product' : 'Add New Product'}</h3>
                <button onClick={() => setShowModal(false)} className="text-slate-400 hover:text-slate-600 p-1 rounded-lg">
                  <X size={18} />
                </button>
              </div>

              <form onSubmit={handleSubmit} className="p-6 overflow-y-auto space-y-6 text-xs flex-1">
                {/* Basic Product Info */}
                <div className="space-y-4">
                  <h4 className="font-extrabold text-slate-900 text-xs tracking-wider border-b pb-2">Product Information</h4>

                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Product Name *</label>
                    <input
                      type="text"
                      required
                      value={formData.name}
                      onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                      className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 font-bold text-sm"
                      placeholder="e.g. Fiber Laser Printer LM500"
                    />
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Category (Tally Stock Group)</label>
                      <input
                        type="text"
                        list="tally-categories-list"
                        value={formData.category}
                        onChange={(e) => setFormData({ ...formData, category: e.target.value })}
                        className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 font-semibold"
                        placeholder="e.g. Spares, Printer & Accessories, Services"
                      />
                      <datalist id="tally-categories-list">
                        {categoryStats.map(([cat]) => (
                          <option key={cat} value={cat} />
                        ))}
                      </datalist>
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Subcategory (Child Stock Group)</label>
                      <input
                        type="text"
                        value={formData.subCategory}
                        onChange={(e) => setFormData({ ...formData, subCategory: e.target.value })}
                        className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 font-semibold"
                        placeholder="e.g. CIJ Inkjet Spares, Printers (Stock)"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Part No.</label>
                      <input
                        type="text"
                        value={formData.partNo}
                        onChange={(e) => setFormData({ ...formData, partNo: e.target.value })}
                        className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 font-mono"
                        placeholder="e.g. 09159"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Alias</label>
                      <input
                        type="text"
                        value={formData.alias}
                        onChange={(e) => setFormData({ ...formData, alias: e.target.value })}
                        className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        placeholder="Optional Alias"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Unit (UOM)</label>
                      <input
                        type="text"
                        value={formData.uom}
                        onChange={(e) => setFormData({ ...formData, uom: e.target.value })}
                        className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        placeholder="Nos, Ltrs, ctg, Kgs"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Alternate Units</label>
                      <input
                        type="text"
                        value={formData.additionalUnits}
                        onChange={(e) => setFormData({ ...formData, additionalUnits: e.target.value })}
                        className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5"
                        placeholder="Optional e.g. Box"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Conversion</label>
                      <input
                        type="number"
                        step="0.01"
                        value={formData.conversion}
                        onChange={(e) => setFormData({ ...formData, conversion: e.target.value })}
                        className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 font-mono"
                        placeholder="0"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Denominator</label>
                      <input
                        type="number"
                        step="0.01"
                        value={formData.denominator}
                        onChange={(e) => setFormData({ ...formData, denominator: e.target.value })}
                        className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 font-mono"
                        placeholder="0"
                      />
                    </div>
                  </div>

                  {/* Statutory / GST Details */}
                  <div className="pt-2 border-t border-slate-100 space-y-3">
                    <h5 className="font-extrabold text-slate-800 text-[11px] uppercase tracking-wider">Statutory & GST Details</h5>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">GST Applicability</label>
                        <select
                          value={formData.gstApplicable}
                          onChange={(e) => setFormData({ ...formData, gstApplicable: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5"
                        >
                          <option value="Applicable">Applicable</option>
                          <option value="Not Applicable">Not Applicable</option>
                          <option value="Undefined">Undefined</option>
                        </select>
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">HSN/SAC Details Mode</label>
                        <input
                          type="text"
                          value={formData.hsnDetailsSource}
                          onChange={(e) => setFormData({ ...formData, hsnDetailsSource: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5"
                          placeholder="As per Company/Stock Group"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">HSN Source of Details</label>
                        <input
                          type="text"
                          value={formData.hsnSource}
                          onChange={(e) => setFormData({ ...formData, hsnSource: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5"
                          placeholder="e.g. Spares, Item, Company"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">HSN / SAC Code</label>
                        <input
                          type="text"
                          value={formData.hsnCode}
                          onChange={(e) => setFormData({ ...formData, hsnCode: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 font-mono"
                          placeholder="e.g. 844319"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">HSN Description</label>
                        <input
                          type="text"
                          value={formData.hsnDescription}
                          onChange={(e) => setFormData({ ...formData, hsnDescription: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5"
                          placeholder="e.g. Spares"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">GST Rate Details Mode</label>
                        <input
                          type="text"
                          value={formData.gstRateDetailsSource}
                          onChange={(e) => setFormData({ ...formData, gstRateDetailsSource: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5"
                          placeholder="As per Company/Stock Group"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">GST Source of Details</label>
                        <input
                          type="text"
                          value={formData.gstSource}
                          onChange={(e) => setFormData({ ...formData, gstSource: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5"
                          placeholder="e.g. Spares, Item, Company"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Taxability Type</label>
                        <select
                          value={formData.taxabilityType}
                          onChange={(e) => setFormData({ ...formData, taxabilityType: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5"
                        >
                          <option value="">—</option>
                          <option value="Taxable">Taxable</option>
                          <option value="Exempt">Exempt</option>
                          <option value="Nil Rated">Nil Rated</option>
                          <option value="Non-GST">Non-GST</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">GST Rate (%)</label>
                        <input
                          type="number"
                          step="0.01"
                          value={formData.gstRate}
                          onChange={(e) => setFormData({ ...formData, gstRate: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 font-mono"
                          placeholder="18"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">CGST (%)</label>
                        <input
                          type="number"
                          step="0.01"
                          value={formData.cgstRate}
                          onChange={(e) => setFormData({ ...formData, cgstRate: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 font-mono"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">SGST (%)</label>
                        <input
                          type="number"
                          step="0.01"
                          value={formData.sgstRate}
                          onChange={(e) => setFormData({ ...formData, sgstRate: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 font-mono"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">IGST (%)</label>
                        <input
                          type="number"
                          step="0.01"
                          value={formData.igstRate}
                          onChange={(e) => setFormData({ ...formData, igstRate: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 font-mono"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Cess (%)</label>
                        <input
                          type="number"
                          step="0.01"
                          value={formData.cessRate}
                          onChange={(e) => setFormData({ ...formData, cessRate: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 font-mono"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Type of Supply</label>
                        <select
                          value={formData.typeOfSupply}
                          onChange={(e) => setFormData({ ...formData, typeOfSupply: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5"
                        >
                          <option value="Goods">Goods</option>
                          <option value="Services">Services</option>
                        </select>
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Rate of Duty</label>
                        <input
                          type="text"
                          value={formData.rateOfDuty}
                          onChange={(e) => setFormData({ ...formData, rateOfDuty: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5"
                          placeholder="Optional (eg 5)"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Calculation Type</label>
                        <input
                          type="text"
                          value={formData.gstCalcType}
                          onChange={(e) => setFormData({ ...formData, gstCalcType: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5"
                          placeholder="On Value"
                        />
                      </div>
                    </div>

                    <div className="flex items-center gap-6 flex-wrap">
                      <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(formData.reverseChargeApplicable)}
                          onChange={(e) => setFormData({ ...formData, reverseChargeApplicable: e.target.checked })}
                        />
                        Reverse Charge Applicable
                      </label>
                      <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(formData.ineligibleItc)}
                          onChange={(e) => setFormData({ ...formData, ineligibleItc: e.target.checked })}
                        />
                        Ineligible for Input Credit (ITC)
                      </label>
                    </div>
                  </div>

                  {/* Additional, Batch & Outward Auto-Fill Details */}
                  <div className="pt-2 border-t border-slate-100 space-y-3">
                    <h5 className="font-extrabold text-slate-800 text-[11px] uppercase tracking-wider">Additional, Batch & Outward Details</h5>
                    <div className="flex items-center gap-5 flex-wrap">
                      <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(formData.isBatchWise)}
                          onChange={(e) => setFormData({ ...formData, isBatchWise: e.target.checked })}
                        />
                        Maintain in batches
                      </label>
                      <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(formData.trackMfgDate)}
                          onChange={(e) => setFormData({ ...formData, trackMfgDate: e.target.checked })}
                        />
                        Track date of manufacturing
                      </label>
                      <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(formData.useExpiryDates)}
                          onChange={(e) => setFormData({ ...formData, useExpiryDates: e.target.checked })}
                        />
                        Use expiry dates
                      </label>
                      <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(formData.autoFillQtyOutward)}
                          onChange={(e) => setFormData({ ...formData, autoFillQtyOutward: e.target.checked })}
                        />
                        Auto Fill Qty (in Outward)
                      </label>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Item Qty (Auto Fill)</label>
                        <input
                          type="text"
                          value={formData.itemQty}
                          onChange={(e) => setFormData({ ...formData, itemQty: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5"
                          placeholder="Optional"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Reorder Level</label>
                        <input
                          type="text"
                          value={formData.reorderLevel}
                          onChange={(e) => setFormData({ ...formData, reorderLevel: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5"
                          placeholder="Optional"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Min Order Qty</label>
                        <input
                          type="text"
                          value={formData.minOrderQty}
                          onChange={(e) => setFormData({ ...formData, minOrderQty: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5"
                          placeholder="Optional"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Opening & Closing Balances */}
                  <div className="pt-2 border-t border-slate-100 space-y-3">
                    <h5 className="font-extrabold text-slate-800 text-[11px] uppercase tracking-wider">Opening & Closing Balance</h5>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Opening Quantity</label>
                        <input
                          type="text"
                          value={formData.openingQty}
                          onChange={(e) => setFormData({ ...formData, openingQty: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5"
                          placeholder="e.g. 1.000 Nos"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Opening Rate</label>
                        <input
                          type="text"
                          value={formData.openingRate}
                          onChange={(e) => setFormData({ ...formData, openingRate: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5"
                          placeholder="e.g. 11.80/Nos"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Opening Value</label>
                        <input
                          type="number"
                          step="0.01"
                          value={formData.openingValue}
                          onChange={(e) => setFormData({ ...formData, openingValue: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 font-mono"
                          placeholder="e.g. 11.80"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Closing Stock</label>
                        <input
                          type="text"
                          value={formData.closingStock}
                          onChange={(e) => setFormData({ ...formData, closingStock: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5"
                          placeholder="e.g. 1.000 Nos"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Closing Rate</label>
                        <input
                          type="text"
                          value={formData.closingRate}
                          onChange={(e) => setFormData({ ...formData, closingRate: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5"
                          placeholder="e.g. 11.80/Nos"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Closing Value</label>
                        <input
                          type="number"
                          step="0.01"
                          value={formData.closingValue}
                          onChange={(e) => setFormData({ ...formData, closingValue: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 font-mono"
                          placeholder="e.g. 11.80"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Costing, Valuation & Standard Pricing */}
                  <div className="pt-2 border-t border-slate-100 space-y-3">
                    <h5 className="font-extrabold text-slate-800 text-[11px] uppercase tracking-wider">Costing, Valuation & Pricing</h5>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Costing Method</label>
                        <input
                          type="text"
                          value={formData.costingMethod}
                          onChange={(e) => setFormData({ ...formData, costingMethod: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5"
                          placeholder="e.g. Avg. Cost, FIFO"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Valuation Method</label>
                        <input
                          type="text"
                          value={formData.valuationMethod}
                          onChange={(e) => setFormData({ ...formData, valuationMethod: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5"
                          placeholder="e.g. Avg. Price"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">MRP Rate</label>
                        <input
                          type="text"
                          value={formData.mrpRate}
                          onChange={(e) => setFormData({ ...formData, mrpRate: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5"
                          placeholder="Optional"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Standard Cost</label>
                        <input
                          type="text"
                          value={formData.standardCost}
                          onChange={(e) => setFormData({ ...formData, standardCost: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5"
                          placeholder="Optional"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Standard Selling Price</label>
                        <input
                          type="text"
                          value={formData.standardPrice}
                          onChange={(e) => setFormData({ ...formData, standardPrice: e.target.value })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5"
                          placeholder="Optional"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Product Description</label>
                      <textarea
                        rows={2}
                        value={formData.description}
                        onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                        className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        placeholder="Detailed product overview..."
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Tally Notes / Remarks</label>
                      <textarea
                        rows={2}
                        value={formData.notes}
                        onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                        className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        placeholder="Tally narration / remarks..."
                      />
                    </div>
                  </div>

                  {/* Option 1: Main Image (Product Profile Photo) */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
                    <div className="space-y-2.5 border border-indigo-200/80 rounded-xl p-3.5 bg-indigo-50/30">
                      <div>
                        <label className="block font-bold text-slate-800 text-xs">
                          Main Image (Product Profile Photo)
                        </label>
                        <p className="text-[10px] text-slate-500 mt-0.5">
                          Shown as this product&apos;s profile image across the app.
                        </p>
                      </div>
                      <div className="flex items-center gap-3">
                        <div
                          onClick={() => formData.imageUrl && openImagePreview([formData.imageUrl], 0, `${formData.name || 'Product'} — Main Image`)}
                          className={`relative w-20 h-20 rounded-xl border-2 border-dashed border-indigo-300 bg-white flex items-center justify-center overflow-hidden shrink-0 ${
                            formData.imageUrl ? 'cursor-pointer border-solid border-indigo-500' : ''
                          }`}
                        >
                          {formData.imageUrl ? (
                            <>
                              <img src={formData.imageUrl} alt="Main Profile" className="w-full h-full object-cover" />
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleRemoveMainImage();
                                }}
                                title="Remove main image"
                                className="absolute top-1 right-1 p-1 rounded-full bg-rose-600/90 hover:bg-rose-700 text-white shadow-xs"
                              >
                                <X size={11} />
                              </button>
                            </>
                          ) : (
                            <ImageIcon size={22} className="text-indigo-300" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1 space-y-1">
                          <input
                            type="file"
                            accept="image/*"
                            disabled={uploadingMainImg}
                            onChange={handleMainImageChange}
                            className="w-full text-[11px] text-slate-500 file:mr-2.5 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-[11px] file:font-bold file:bg-indigo-600 file:text-white hover:file:bg-indigo-700 transition-colors cursor-pointer disabled:opacity-50"
                          />
                          {uploadingMainImg && (
                            <p className="text-[10px] font-semibold text-indigo-600 flex items-center gap-1">
                              <Loader2 size={11} className="animate-spin" /> Uploading image to cloud...
                            </p>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Option 2: Multiple Supporting Images */}
                    <div className="space-y-2.5 border border-slate-200 rounded-xl p-3.5 bg-slate-50/60">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <label className="block font-bold text-slate-800 text-xs">
                            Supporting Images (Multiple)
                          </label>
                          <p className="text-[10px] text-slate-500 mt-0.5">
                            Add extra angles, packaging, or datasheet photos.
                          </p>
                        </div>
                        <span className="text-[10px] font-bold text-slate-500 shrink-0">
                          {(formData.images || []).length} added
                        </span>
                      </div>
                      <input
                        type="file"
                        accept="image/*"
                        multiple
                        disabled={uploadingSupportImgs}
                        onChange={handleSupportingImagesChange}
                        className="w-full text-[11px] text-slate-500 file:mr-2.5 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-[11px] file:font-bold file:bg-slate-800 file:text-white hover:file:bg-slate-900 transition-colors cursor-pointer disabled:opacity-50"
                      />
                      {uploadingSupportImgs && (
                        <p className="text-[10px] font-semibold text-slate-600 flex items-center gap-1">
                          <Loader2 size={11} className="animate-spin" /> Uploading supporting images...
                        </p>
                      )}
                      {(formData.images || []).length > 0 && (
                        <div className="grid grid-cols-4 gap-2 pt-1">
                          {formData.images.map((imgUrl, idx) => (
                            <div
                              key={idx}
                              className="relative rounded-lg border border-slate-200 overflow-hidden bg-white aspect-square"
                            >
                              <img
                                src={imgUrl}
                                alt={`Supporting ${idx + 1}`}
                                onClick={() => openImagePreview(formData.images, idx, `${formData.name || 'Product'} — Supporting Images`)}
                                className="w-full h-full object-cover cursor-pointer"
                              />
                              <button
                                type="button"
                                onClick={() => handleRemoveSupportingImageAt(idx)}
                                title="Remove supporting image"
                                className="absolute top-1 right-1 p-0.5 rounded-full bg-rose-600/90 hover:bg-rose-700 text-white shadow-xs"
                              >
                                <X size={10} />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-100 shrink-0">
                  <button
                    type="button"
                    onClick={() => setShowModal(false)}
                    className="px-4 py-2 border border-slate-200 rounded-xl font-semibold text-slate-600 hover:bg-slate-50 text-xs"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white font-bold px-5 py-2.5 rounded-xl text-xs shadow-md shadow-indigo-600/20"
                  >
                    {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
                    Save Product
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* View All Tally Stock Item Details Modal */}
      <AnimatePresence>
        {viewingProduct && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setViewingProduct(null)}
            className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              onClick={(e) => e.stopPropagation()}
              className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden"
            >
              <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50 shrink-0 gap-3">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div
                    onClick={() =>
                      getProductImages(viewingProduct).length > 0 &&
                      openImagePreview(getProductImages(viewingProduct), 0, viewingProduct.name)
                    }
                    className={`w-12 h-12 rounded-xl border border-slate-200 bg-white flex items-center justify-center overflow-hidden shrink-0 ${
                      viewingProduct.imageUrl ? 'cursor-pointer hover:ring-2 hover:ring-indigo-500/40' : ''
                    }`}
                  >
                    {viewingProduct.imageUrl ? (
                      <img src={viewingProduct.imageUrl} alt={viewingProduct.name} className="w-full h-full object-cover" />
                    ) : (
                      <ImageIcon size={20} className="text-slate-300" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <h3 className="font-extrabold text-slate-900 text-base truncate">{viewingProduct.name}</h3>
                    <p className="text-[11px] font-semibold text-slate-500 mt-0.5 truncate">
                      {viewingProduct.fullGroupPath || viewingProduct.category || 'Uncategorized'}
                      {viewingProduct.partNo ? ` • Part No: ${viewingProduct.partNo}` : ''}
                      {viewingProduct.alias ? ` • Alias: ${viewingProduct.alias}` : ''}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setViewingProduct(null)}
                  className="text-slate-400 hover:text-slate-700 p-1.5 rounded-lg hover:bg-slate-200/60"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="p-6 overflow-y-auto space-y-5 text-xs flex-1">
                {/* Top Summary Grid (Tally Prime Stock Item Layout) */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Left: General & Additional Details */}
                  <div className="rounded-2xl border border-slate-200 p-4 space-y-3 bg-slate-50/40">
                    <h4 className="font-extrabold text-slate-800 text-[11px] uppercase tracking-wider border-b border-slate-200 pb-1.5">
                      General & Additional Details
                    </h4>
                    <div className="grid grid-cols-2 gap-y-2 gap-x-3">
                      <span className="text-slate-500 font-semibold">Category</span>
                      <span className="font-bold text-slate-900">
                        {viewingProduct.category || 'Uncategorized'}
                      </span>

                      <span className="text-slate-500 font-semibold">Subcategory</span>
                      <span className="font-semibold text-slate-800">
                        {viewingProduct.subCategory || '—'}
                      </span>

                      <span className="text-slate-500 font-semibold">Part No.</span>
                      <span className="font-mono font-bold text-slate-900">{viewingProduct.partNo || '—'}</span>

                      <span className="text-slate-500 font-semibold">Alias</span>
                      <span className="font-semibold text-slate-800">{viewingProduct.alias || '—'}</span>

                      <span className="text-slate-500 font-semibold">Units</span>
                      <span className="font-bold text-slate-900">
                        {viewingProduct.uom || 'Nos'}
                        {viewingProduct.additionalUnits ? ` (Alt: ${viewingProduct.additionalUnits}${viewingProduct.conversion ? ` — ${viewingProduct.conversion}:${viewingProduct.denominator || 1}` : ''})` : ''}
                      </span>

                      <span className="text-slate-500 font-semibold">Maintain in batches</span>
                      <span className="font-bold text-slate-900">{viewingProduct.isBatchWise ? 'Yes' : 'No'}</span>

                      <span className="text-slate-500 font-semibold">Track date of manufacturing</span>
                      <span className="font-bold text-slate-900">{viewingProduct.trackMfgDate ? 'Yes' : 'No'}</span>

                      <span className="text-slate-500 font-semibold">Use expiry dates</span>
                      <span className="font-bold text-slate-900">{viewingProduct.useExpiryDates ? 'Yes' : 'No'}</span>

                      <span className="text-slate-500 font-semibold">Auto Fill Qty (in Outward)</span>
                      <span className="font-bold text-slate-900">
                        {viewingProduct.autoFillQtyOutward ? 'Yes' : 'No'}
                        {viewingProduct.itemQty ? ` • Item Qty: ${viewingProduct.itemQty}` : ''}
                      </span>

                      <span className="text-slate-500 font-semibold">Costing / Valuation</span>
                      <span className="font-semibold text-slate-800">
                        {[viewingProduct.costingMethod, viewingProduct.valuationMethod].filter(Boolean).join(' / ') || '—'}
                      </span>

                      <span className="text-slate-500 font-semibold">Std Cost / Selling Price</span>
                      <span className="font-semibold text-slate-800">
                        {viewingProduct.standardCost || viewingProduct.standardPrice
                          ? `${viewingProduct.standardCost || '—'} / ${viewingProduct.standardPrice || '—'}`
                          : '—'}
                      </span>

                      <span className="text-slate-500 font-semibold">MRP / Reorder / Min Qty</span>
                      <span className="font-semibold text-slate-800">
                        {[
                          viewingProduct.mrpRate ? `MRP: ${viewingProduct.mrpRate}` : '',
                          viewingProduct.reorderLevel ? `Reorder: ${viewingProduct.reorderLevel}` : '',
                          viewingProduct.minOrderQty ? `Min: ${viewingProduct.minOrderQty}` : '',
                        ].filter(Boolean).join(' • ') || '—'}
                      </span>
                    </div>
                  </div>

                  {/* Right: Statutory Details */}
                  <div className="rounded-2xl border border-slate-200 p-4 space-y-3 bg-slate-50/40">
                    <h4 className="font-extrabold text-slate-800 text-[11px] uppercase tracking-wider border-b border-slate-200 pb-1.5">
                      Statutory & GST Details
                    </h4>
                    <div className="grid grid-cols-2 gap-y-2 gap-x-3">
                      <span className="text-slate-500 font-semibold">GST Applicability</span>
                      <span className="font-bold text-slate-900">{viewingProduct.gstApplicable || '—'}</span>

                      <span className="text-slate-500 font-semibold">HSN/SAC Details</span>
                      <span className="font-bold text-slate-900">{viewingProduct.hsnDetailsSource || '—'}</span>

                      <span className="text-slate-500 font-semibold">HSN Source of details</span>
                      <span className="font-semibold text-slate-800">{viewingProduct.hsnSource || '—'}</span>

                      <span className="text-slate-500 font-semibold">HSN / SAC</span>
                      <span className="font-mono font-bold text-slate-900">{viewingProduct.hsnCode || '—'}</span>

                      <span className="text-slate-500 font-semibold">HSN Description</span>
                      <span className="font-semibold text-slate-800">{viewingProduct.hsnDescription || '—'}</span>

                      <span className="text-slate-500 font-semibold">GST Rate Details</span>
                      <span className="font-bold text-slate-900">{viewingProduct.gstRateDetailsSource || '—'}</span>

                      <span className="text-slate-500 font-semibold">GST Source of details</span>
                      <span className="font-semibold text-slate-800">{viewingProduct.gstSource || '—'}</span>

                      <span className="text-slate-500 font-semibold">Taxability Type</span>
                      <span className="font-bold text-slate-900">{viewingProduct.taxabilityType || '—'}</span>

                      <span className="text-slate-500 font-semibold">GST Rate</span>
                      <span className="font-mono font-bold text-emerald-700">
                        {Number(viewingProduct.gstRate || 0)}%
                        {(Number(viewingProduct.cgstRate) > 0 || Number(viewingProduct.sgstRate) > 0 || Number(viewingProduct.igstRate) > 0 || Number(viewingProduct.cessRate) > 0) && (
                          <span className="text-[10px] font-semibold text-slate-500 ml-1">
                            (CGST {viewingProduct.cgstRate || 0}% / SGST {viewingProduct.sgstRate || 0}% / IGST {viewingProduct.igstRate || 0}%{Number(viewingProduct.cessRate) > 0 ? ` / Cess ${viewingProduct.cessRate}%` : ''})
                          </span>
                        )}
                      </span>

                      <span className="text-slate-500 font-semibold">Type of Supply</span>
                      <span className="font-bold text-slate-900">{viewingProduct.typeOfSupply || '—'}</span>

                      <span className="text-slate-500 font-semibold">Rate of Duty</span>
                      <span className="font-semibold text-slate-800">{viewingProduct.rateOfDuty || '—'}</span>

                      <span className="text-slate-500 font-semibold">Calc / RCM / Ineligible ITC</span>
                      <span className="font-semibold text-slate-800">
                        {[
                          viewingProduct.gstCalcType || '',
                          viewingProduct.reverseChargeApplicable ? 'RCM: Yes' : '',
                          viewingProduct.ineligibleItc ? 'Ineligible ITC' : '',
                          viewingProduct.isNonGstGoods ? 'Non-GST' : '',
                        ].filter(Boolean).join(' • ') || '—'}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Opening & Closing Balances */}
                <div className="rounded-2xl border border-slate-200 p-4 bg-white">
                  <h4 className="font-extrabold text-slate-800 text-[11px] uppercase tracking-wider border-b border-slate-100 pb-1.5 mb-3">
                    Opening, Closing & Movement Balances
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/70">
                      <div className="text-[10px] font-bold uppercase text-slate-500">Opening Balance</div>
                      <div className="text-sm font-extrabold text-slate-900 mt-0.5">{viewingProduct.openingQty || '—'}</div>
                      <div className="text-[11px] font-semibold text-slate-500">
                        Rate: {viewingProduct.openingRate || '—'} • Value: {Number(viewingProduct.openingValue || 0).toFixed(2)}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-emerald-50/50 border border-emerald-200/70">
                      <div className="text-[10px] font-bold uppercase text-emerald-700">Closing Balance</div>
                      <div className="text-sm font-extrabold text-emerald-900 mt-0.5">{viewingProduct.closingStock || '—'}</div>
                      <div className="text-[11px] font-semibold text-emerald-700/80">
                        Rate: {viewingProduct.closingRate || '—'} • Value: {Number(viewingProduct.closingValue || 0).toFixed(2)}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/70">
                      <div className="text-[10px] font-bold uppercase text-slate-500">Inward</div>
                      <div className="text-sm font-extrabold text-slate-900 mt-0.5">{viewingProduct.inwardQty || '—'}</div>
                      <div className="text-[11px] font-semibold text-slate-500">Value: {Number(viewingProduct.inwardValue || 0).toFixed(2)}</div>
                    </div>
                    <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/70">
                      <div className="text-[10px] font-bold uppercase text-slate-500">Outward</div>
                      <div className="text-sm font-extrabold text-slate-900 mt-0.5">{viewingProduct.outwardQty || '—'}</div>
                      <div className="text-[11px] font-semibold text-slate-500">Value: {Number(viewingProduct.outwardValue || 0).toFixed(2)}</div>
                    </div>
                  </div>
                </div>

                {/* Supporting Images Gallery */}
                {getSupportingImages(viewingProduct).length > 0 && (
                  <div className="rounded-2xl border border-slate-200 p-4 bg-white">
                    <h4 className="font-extrabold text-slate-800 text-[11px] uppercase tracking-wider border-b border-slate-100 pb-1.5 mb-2.5">
                      Supporting Images ({getSupportingImages(viewingProduct).length})
                    </h4>
                    <div className="flex items-center gap-2.5 flex-wrap">
                      {getSupportingImages(viewingProduct).map((imgUrl, idx) => {
                        const all = getProductImages(viewingProduct);
                        const startIdx = viewingProduct.imageUrl ? idx + 1 : idx;
                        return (
                          <div
                            key={idx}
                            onClick={() => openImagePreview(all, startIdx, viewingProduct.name)}
                            className="w-16 h-16 rounded-xl border border-slate-200 overflow-hidden bg-slate-50 cursor-pointer hover:ring-2 hover:ring-indigo-500/50 hover:scale-105 transition-all"
                          >
                            <img src={imgUrl} alt={`${viewingProduct.name} supporting ${idx + 1}`} className="w-full h-full object-cover" />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Description, Notes & Tally Metadata */}
                {(viewingProduct.description || viewingProduct.notes || viewingProduct.tallySync?.guid) && (
                  <div className="rounded-2xl border border-slate-200 p-4 space-y-2 bg-slate-50/40">
                    {viewingProduct.description && (
                      <div>
                        <span className="text-[10px] font-bold uppercase text-slate-500">Description: </span>
                        <span className="text-slate-800 font-semibold">{viewingProduct.description}</span>
                      </div>
                    )}
                    {viewingProduct.notes && (
                      <div>
                        <span className="text-[10px] font-bold uppercase text-slate-500">Notes: </span>
                        <span className="text-slate-800 font-semibold">{viewingProduct.notes}</span>
                      </div>
                    )}
                    {viewingProduct.tallySync?.guid && (
                      <div className="pt-1 border-t border-slate-200/70 flex flex-wrap gap-x-4 gap-y-1 text-[10px] font-mono text-slate-500">
                        <span>GUID: {viewingProduct.tallySync.guid}</span>
                        {viewingProduct.tallySync.masterId && <span>MasterID: {viewingProduct.tallySync.masterId}</span>}
                        {viewingProduct.tallySync.alterId != null && <span>AlterID: {viewingProduct.tallySync.alterId}</span>}
                        {viewingProduct.tallySync.lastSyncedAt && (
                          <span>Last Synced: {new Date(viewingProduct.tallySync.lastSyncedAt).toLocaleString()}</span>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="px-6 py-3.5 border-t border-slate-100 bg-slate-50 flex items-center justify-between gap-2 flex-wrap shrink-0">
                <button
                  type="button"
                  disabled={deepSyncing}
                  onClick={() => handleDeepSyncProduct(viewingProduct)}
                  className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl disabled:opacity-50"
                >
                  {deepSyncing ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                  Refresh from Tally
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const p = viewingProduct;
                      setViewingProduct(null);
                      handleOpenModal(p);
                    }}
                    className="flex items-center gap-1.5 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs rounded-xl"
                  >
                    <Edit2 size={14} />
                    Edit Product
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewingProduct(null)}
                    className="px-4 py-2 bg-white border border-slate-200 text-slate-700 font-bold text-xs rounded-xl hover:bg-slate-100"
                  >
                    Close
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Delete Confirmation Modal */}
      <AnimatePresence>
        {deleteConfirm.show && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <div className="bg-white rounded-2xl p-6 max-w-sm w-full space-y-4 text-center">
              <div className="w-12 h-12 rounded-full bg-rose-50 text-rose-600 mx-auto flex items-center justify-center">
                <AlertTriangle size={24} />
              </div>
              <h3 className="font-bold text-slate-800 text-base">Delete Product</h3>
              <p className="text-xs text-slate-500">Are you sure you want to delete this product from the catalog?</p>
              <div className="flex items-center justify-center gap-3 pt-2">
                <button
                  onClick={() => setDeleteConfirm({ show: false, id: null })}
                  className="px-4 py-2 border border-slate-200 rounded-xl text-xs font-semibold text-slate-600"
                >
                  Cancel
                </button>
                <button
                  onClick={handleDelete}
                  className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-semibold"
                >
                  Confirm Delete
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      {/* Image Gallery Preview Modal */}
      <AnimatePresence>
        {previewImageModal.show && previewImageModal.images.length > 0 && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setPreviewImageModal({ show: false, images: [], index: 0, title: '' })}
            className="fixed inset-0 z-50 bg-slate-900/80 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              onClick={(e) => e.stopPropagation()}
              className="bg-white rounded-3xl p-4 max-w-3xl w-full max-h-[90vh] overflow-hidden shadow-2xl relative flex flex-col items-center border border-slate-200"
            >
              <button
                onClick={() => setPreviewImageModal({ show: false, images: [], index: 0, title: '' })}
                className="absolute top-4 right-4 p-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-full transition-all z-10"
              >
                <X size={20} />
              </button>
              {previewImageModal.title && (
                <h3 className="text-sm font-extrabold text-slate-900 mb-3 px-10 text-center">
                  {previewImageModal.title}
                  {previewImageModal.images.length > 1 && (
                    <span className="ml-2 text-xs font-bold text-slate-400">
                      ({previewImageModal.index + 1} / {previewImageModal.images.length})
                    </span>
                  )}
                </h3>
              )}
              <div className="relative w-full max-h-[68vh] flex items-center justify-center overflow-hidden rounded-2xl bg-slate-50 border border-slate-100 p-2">
                {previewImageModal.images.length > 1 && (
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewImageModal((prev) => ({
                        ...prev,
                        index: (prev.index - 1 + prev.images.length) % prev.images.length,
                      }))
                    }
                    className="absolute left-3 p-2 rounded-full bg-white/90 hover:bg-white text-slate-800 shadow-md border border-slate-200 z-10"
                  >
                    <ChevronLeft size={18} />
                  </button>
                )}
                <img
                  src={previewImageModal.images[previewImageModal.index]}
                  alt={previewImageModal.title || 'Preview'}
                  className="max-w-full max-h-[64vh] object-contain rounded-xl shadow-md"
                />
                {previewImageModal.images.length > 1 && (
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewImageModal((prev) => ({
                        ...prev,
                        index: (prev.index + 1) % prev.images.length,
                      }))
                    }
                    className="absolute right-3 p-2 rounded-full bg-white/90 hover:bg-white text-slate-800 shadow-md border border-slate-200 z-10"
                  >
                    <ChevronRight size={18} />
                  </button>
                )}
              </div>
              {previewImageModal.images.length > 1 && (
                <div className="flex items-center gap-2 mt-3 overflow-x-auto max-w-full pb-1">
                  {previewImageModal.images.map((imgUrl, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => setPreviewImageModal((prev) => ({ ...prev, index: idx }))}
                      className={`w-12 h-12 rounded-lg overflow-hidden border-2 shrink-0 transition-all ${
                        idx === previewImageModal.index
                          ? 'border-indigo-600 ring-2 ring-indigo-500/30'
                          : 'border-slate-200 opacity-70 hover:opacity-100'
                      }`}
                    >
                      <img src={imgUrl} alt={`Thumb ${idx + 1}`} className="w-full h-full object-cover" />
                    </button>
                  ))}
                </div>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default Products;
