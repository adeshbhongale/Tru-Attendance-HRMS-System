import React, { useEffect, useState } from 'react';
import {
  ScrollView,
  StatusBar,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  ArrowRightLeft,
  Clock,
  FolderTree,
  House as Home,
  Package,
  PlusCircle,
  RotateCcw,
} from 'lucide-react-native';
import MaterialModuleFooter from '../components/MaterialModuleFooter';
import materialApi from '../api/materialApi';
import {
  fetchLivePendingRequestsCount,
  getCachedPendingCount,
} from '../utils/pendingCount';

const HUB_ITEMS = [
  {
    key: 'dashboard',
    label: 'Dashboard',
    icon: Home,
    iconColor: '#4f46e5',
    bg: '#eef2ff',
    screen: 'MaterialDashboard',
  },
  {
    key: 'transactions',
    label: 'All Transactions',
    icon: Package,
    iconColor: '#2563eb',
    bg: '#eff6ff',
    screen: 'MaterialListScreen',
  },
  {
    key: 'create_request',
    label: 'Create Request',
    icon: PlusCircle,
    iconColor: '#059669',
    bg: '#ecfdf5',
    screen: 'MaterialRequestScreen',
  },
  {
    key: 'pending',
    label: 'Pending Requests',
    icon: Clock,
    iconColor: '#d97706',
    bg: '#fef3c7',
    screen: 'PendingTransactionsScreen',
  },
  {
    key: 'transfers',
    label: 'Transfers',
    icon: ArrowRightLeft,
    iconColor: '#ea580c',
    bg: '#ffedd5',
    screen: 'TransferListScreen',
  },
  {
    key: 'returns',
    label: 'Returns',
    icon: RotateCcw,
    iconColor: '#dc2626',
    bg: '#fef2f2',
    screen: 'ReturnListScreen',
  },
  {
    key: 'tree',
    label: 'Materials Tree',
    icon: FolderTree,
    iconColor: '#9333ea',
    bg: '#f3e8ff',
    screen: 'MaterialsTreeScreen',
  }
];

const MaterialMovementHubScreen = ({ navigation }) => {
  const [pendingCount, setPendingCount] = useState(0);
  const [isStoreTL, setIsStoreTL] = useState(false);

  const loadHubState = async () => {
    try {
      const userStr = await AsyncStorage.getItem('user');
      const u = userStr ? JSON.parse(userStr) : null;
      const uid = String(u?._id || u?.id || u?.user?._id || u?.user?.id || '').trim();
      const role = String(u?.role || u?.user?.role || '').toLowerCase().trim();

      if (uid) {
        const [cachedCount, cachedTl] = await Promise.all([
          getCachedPendingCount(uid),
          AsyncStorage.getItem(`@material_is_store_tl_${uid}`).catch(() => null),
        ]);
        if (cachedCount !== null) setPendingCount(cachedCount);
        if (cachedTl !== null) setIsStoreTL(cachedTl === '1');
      }

      const [live, storeEmpRes] = await Promise.all([
        fetchLivePendingRequestsCount(),
        materialApi.getStoreEmployees().catch(() => ({})),
      ]);

      setPendingCount(live);

      const storeData = (storeEmpRes && storeEmpRes.data) || storeEmpRes || {};
      const storeTeamLead = !Array.isArray(storeData) ? (storeData.teamLead || null) : null;
      const storeTlId = storeTeamLead
        ? String(typeof storeTeamLead === 'object' ? (storeTeamLead._id || storeTeamLead.id || '') : storeTeamLead).trim()
        : '';
      const matchedStoreTL = Boolean((uid && storeTlId && storeTlId === uid) || role === 'store_team_lead');
      setIsStoreTL(matchedStoreTL);
      if (uid) {
        AsyncStorage.setItem(`@material_is_store_tl_${uid}`, matchedStoreTL ? '1' : '0').catch(() => {});
      }
    } catch (_) {}
  };

  useEffect(() => {
    loadHubState();
    const unsub = navigation?.addListener
      ? navigation.addListener('focus', () => {
          loadHubState();
        })
      : null;
    return () => {
      if (unsub) unsub();
    };
  }, [navigation]);

  const visibleHubItems = isStoreTL
    ? HUB_ITEMS.filter((item) => item.key !== 'create_request')
    : HUB_ITEMS;

  return (
    <View className="flex-1 bg-[#f6f8fc]">
      <StatusBar barStyle="light-content" backgroundColor="#1972e9" />

      {/* Header matching HR Hub */}
      <View className="bg-[#1972e9] pt-14 pb-6 px-6 rounded-b-[40px] shadow-sm flex-row items-center">
        <View>
          <Text className="text-white text-[20px] font-bold tracking-wide">
            Material Movement
          </Text>
          <Text className="text-white/70 text-[12px] font-semibold mt-0.5">
            MMS Feature Hub & Quick Access
          </Text>
        </View>
      </View>

      <ScrollView
        className="flex-1"
        contentContainerStyle={{ padding: 20, paddingBottom: 20 }}
        showsVerticalScrollIndicator={false}
      >
        <View className="flex-row flex-wrap justify-between">
          {visibleHubItems.map((item) => {
            const Icon = item.icon;
            const badgeCount = item.key === 'pending' ? pendingCount : 0;

            return (
              <TouchableOpacity
                key={item.key}
                activeOpacity={0.9}
                onPress={() => navigation.navigate(item.screen)}
                className="bg-white rounded-[28px] p-6 w-[47%] items-center justify-center mb-4 shadow-lg shadow-slate-100/50 relative overflow-visible"
              >
                {badgeCount > 0 ? (
                  <View
                    style={{
                      position: 'absolute',
                      top: 10,
                      right: 12,
                      backgroundColor: '#ef4444',
                      minWidth: 22,
                      height: 22,
                      borderRadius: 11,
                      paddingHorizontal: 6,
                      justifyContent: 'center',
                      alignItems: 'center',
                      borderWidth: 2,
                      borderColor: '#ffffff',
                      shadowColor: '#ef4444',
                      shadowOffset: { width: 0, height: 2 },
                      shadowOpacity: 0.35,
                      shadowRadius: 4,
                      elevation: 4,
                      zIndex: 10,
                    }}
                  >
                    <Text
                      style={{
                        color: '#ffffff',
                        fontSize: 11,
                        fontWeight: '900',
                        textAlign: 'center',
                      }}
                    >
                      {badgeCount > 99 ? '99+' : badgeCount}
                    </Text>
                  </View>
                ) : null}

                <View
                  className="w-14 h-14 rounded-full justify-center items-center mb-4"
                  style={{ backgroundColor: item.bg }}
                >
                  <Icon size={24} color={item.iconColor} />
                </View>
                <Text className="text-slate-800 font-bold text-[14px] text-center tracking-wide">
                  {item.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </ScrollView>

      {/* Material Module Footer */}
      <MaterialModuleFooter navigation={navigation} currentScreen="hub" />
    </View>
  );
};

export default MaterialMovementHubScreen;
