import React, { useState, useEffect, useMemo } from 'react';
import {
  Modal,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  FlatList,
  Image,
  StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Search, X, Package, RefreshCw } from 'lucide-react-native';
import materialApi from '../api/materialApi';
import { getFullProfileImageUrl } from '../../../utils/imageUrl';

const resolveProductImage = (item) => {
  const raw =
    (item && typeof item.imageUrl === 'string' && item.imageUrl.trim()) ||
    (item && Array.isArray(item.images) && item.images.find((u) => typeof u === 'string' && u.trim())) ||
    '';
  if (!raw) return null;
  return getFullProfileImageUrl(raw) || raw;
};

const ProductThumbnail = ({ uri }) => {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [uri]);

  if (!uri || failed) {
    return (
      <View style={styles.thumbFallback}>
        <Package size={22} color="#4f46e5" />
      </View>
    );
  }

  return (
    <Image
      source={{ uri }}
      style={styles.thumbImage}
      resizeMode="cover"
      onError={() => setFailed(true)}
    />
  );
};

const ProductMasterSelectModal = ({ visible, onClose, onSelect }) => {
  const [products, setProducts] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (visible) {
      setSearchQuery('');
      loadProducts();
    }
  }, [visible]);

  const loadProducts = async () => {
    try {
      setLoading(true);
      setErrorMsg('');
      const res = await materialApi.getMasterProducts();
      if (res && res.success) {
        setProducts(Array.isArray(res.products) ? res.products : []);
      } else {
        setErrorMsg(res?.message || 'Could not load products from Product Master.');
      }
    } catch (e) {
      setErrorMsg('Failed to fetch Product Master.');
    } finally {
      setLoading(false);
    }
  };

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return products;
    return products.filter((p) => {
      const name = String(p.name || '').toLowerCase();
      const partNo = String(p.partNo || '').toLowerCase();
      const hsnCode = String(p.hsnCode || '').toLowerCase();
      const alias = String(p.alias || '').toLowerCase();
      const uom = String(p.uom || '').toLowerCase();
      const cat = String(p.category || '').toLowerCase();
      const subCat = String(p.subCategory || '').toLowerCase();
      return (
        name.includes(q) ||
        partNo.includes(q) ||
        hsnCode.includes(q) ||
        alias.includes(q) ||
        uom.includes(q) ||
        cat.includes(q) ||
        subCat.includes(q)
      );
    });
  }, [products, searchQuery]);

  const handleSelectItem = (item) => {
    const resolvedName = String(item.name || '').trim();
    const resolvedUnit = String(item.uom || '').trim() || 'Nos';
    const imageUri = resolveProductImage(item);

    onSelect({
      productId: item._id || item.id || '',
      name: resolvedName,
      materialName: resolvedName,
      unit: resolvedUnit,
      partNo: String(item.partNo || '').trim(),
      hsnCode: String(item.hsnCode || '').trim(),
      imageUrl: imageUri || '',
      category: String(item.category || '').trim(),
    });
    onClose();
  };

  if (!visible) return null;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.container}>
        {/* Header */}
        <View style={styles.header}>
          <View style={styles.headerTitleRow}>
            <Package size={20} color="#4f46e5" />
            <Text style={styles.headerTitle}>Select Product (Product Master)</Text>
          </View>
          <View style={styles.headerRight}>
            <TouchableOpacity onPress={loadProducts} disabled={loading} style={styles.iconBtn}>
              <RefreshCw size={18} color="#4f46e5" />
            </TouchableOpacity>
            <TouchableOpacity onPress={onClose} style={styles.iconBtn}>
              <X size={22} color="#64748b" />
            </TouchableOpacity>
          </View>
        </View>

        {/* Search Bar */}
        <View style={styles.searchContainer}>
          <View style={styles.searchBox}>
            <Search size={18} color="#94a3b8" />
            <TextInput
              style={styles.searchInput}
              placeholder="Search by Name, Part No, HSN, or Category..."
              placeholderTextColor="#94a3b8"
              value={searchQuery}
              onChangeText={setSearchQuery}
              autoFocus
            />
            {searchQuery.length > 0 && (
              <TouchableOpacity onPress={() => setSearchQuery('')}>
                <X size={16} color="#94a3b8" />
              </TouchableOpacity>
            )}
          </View>
          {!loading && (
            <Text style={styles.countText}>
              Showing {filtered.length} of {products.length} product(s)
            </Text>
          )}
        </View>

        {/* Products List */}
        {loading ? (
          <View style={styles.centerContainer}>
            <ActivityIndicator size="large" color="#4f46e5" />
            <Text style={styles.loadingText}>Loading Product Master...</Text>
          </View>
        ) : (
          <FlatList
            data={filtered}
            keyExtractor={(item, index) => String(item._id || item.id || item.name || index)}
            initialNumToRender={20}
            maxToRenderPerBatch={20}
            windowSize={10}
            keyboardShouldPersistTaps="handled"
            renderItem={({ item }) => {
              const imageUri = resolveProductImage(item);
              const unitLabel = String(item.uom || '').trim() || 'Nos';
              const partNo = String(item.partNo || '').trim();
              const hsnCode = String(item.hsnCode || '').trim();

              return (
                <TouchableOpacity
                  style={styles.itemRow}
                  activeOpacity={0.75}
                  onPress={() => handleSelectItem(item)}
                >
                  <ProductThumbnail uri={imageUri} />

                  <View style={styles.itemInfo}>
                    <Text style={styles.itemName} numberOfLines={2}>
                      {item.name}
                    </Text>

                    <View style={styles.metaRow}>
                      <View style={styles.metaChip}>
                        <Text style={styles.metaChipLabel}>Part No: </Text>
                        <Text style={styles.metaChipValue} numberOfLines={1}>
                          {partNo || '—'}
                        </Text>
                      </View>
                      <View style={styles.metaChip}>
                        <Text style={styles.metaChipLabel}>HSN: </Text>
                        <Text style={styles.metaChipValue} numberOfLines={1}>
                          {hsnCode || '—'}
                        </Text>
                      </View>
                    </View>

                    {item.category ? (
                      <Text style={styles.itemSub} numberOfLines={1}>
                        {item.category}
                        {item.subCategory ? ` › ${item.subCategory}` : ''}
                      </Text>
                    ) : null}
                  </View>

                  <View style={styles.badgeColumn}>
                    <View style={styles.unitBadge}>
                      <Text style={styles.unitText}>{unitLabel}</Text>
                    </View>
                  </View>
                </TouchableOpacity>
              );
            }}
            contentContainerStyle={styles.listContent}
            ListEmptyComponent={
              <View style={styles.emptyBox}>
                <Package size={36} color="#cbd5e1" />
                <Text style={styles.emptyText}>
                  {errorMsg || 'No matching products found in Product Master.'}
                </Text>
              </View>
            }
          />
        )}
      </SafeAreaView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#f8fafc',
  },
  header: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    backgroundColor: '#ffffff',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  headerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  headerTitle: {
    fontSize: 16,
    fontWeight: 'bold',
    color: '#0f172a',
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  iconBtn: {
    padding: 6,
  },
  searchContainer: {
    padding: 12,
    paddingBottom: 8,
    backgroundColor: '#ffffff',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f1f5f9',
    borderRadius: 10,
    paddingHorizontal: 12,
    height: 44,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    color: '#0f172a',
  },
  countText: {
    fontSize: 11,
    color: '#64748b',
    marginTop: 6,
    marginLeft: 2,
  },
  centerContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 12,
  },
  loadingText: {
    fontSize: 14,
    color: '#64748b',
  },
  listContent: {
    padding: 12,
    paddingBottom: 28,
  },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderRadius: 12,
    padding: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 12,
  },
  thumbImage: {
    width: 52,
    height: 52,
    borderRadius: 10,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  thumbFallback: {
    width: 52,
    height: 52,
    borderRadius: 10,
    backgroundColor: '#eef2ff',
    borderWidth: 1,
    borderColor: '#e0e7ff',
    justifyContent: 'center',
    alignItems: 'center',
  },
  itemInfo: {
    flex: 1,
    minWidth: 0,
  },
  itemName: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0f172a',
    lineHeight: 19,
  },
  metaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 5,
  },
  metaChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    maxWidth: '100%',
  },
  metaChipLabel: {
    fontSize: 10,
    fontWeight: '600',
    color: '#64748b',
  },
  metaChipValue: {
    fontSize: 10,
    fontWeight: '700',
    color: '#334155',
    flexShrink: 1,
  },
  itemSub: {
    fontSize: 11,
    color: '#64748b',
    marginTop: 4,
  },
  badgeColumn: {
    alignItems: 'flex-end',
    justifyContent: 'center',
    gap: 4,
  },
  unitBadge: {
    backgroundColor: '#eef2ff',
    borderWidth: 1,
    borderColor: '#c7d2fe',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  unitText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#4338ca',
  },
  emptyBox: {
    padding: 36,
    alignItems: 'center',
    gap: 10,
  },
  emptyText: {
    color: '#94a3b8',
    fontSize: 14,
    textAlign: 'center',
  },
});

export default ProductMasterSelectModal;
