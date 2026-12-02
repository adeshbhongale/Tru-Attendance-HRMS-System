import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Application from "expo-application";
import {
  Building,
  ChevronRight,
  Eye,
  EyeOff,
  KeyRound,
  Mail,
  Phone,
  ShieldCheck,
  X,
} from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Linking,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import api from "../api/axios";
import { registerPushToken } from "../utils/notifications";

const LoginScreen = ({ navigation }) => {
  const [companyCode, setCompanyCode] = useState("");
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [showAdminModal, setShowAdminModal] = useState(false);
  const [toast, setToast] = useState({
    show: false,
    message: "",
    type: "success",
  });

  const mobileInputRef = useRef(null);
  const passwordInputRef = useRef(null);

  useEffect(() => {
    const checkLogin = async () => {
      try {
        const { getSecureToken, removeSecureToken } = require("../utils/secureStorage");
        const token = await getSecureToken();
        const user = await AsyncStorage.getItem("user");
        const savedCompanyCode = await AsyncStorage.getItem("companyCode");

        if (savedCompanyCode) {
          setCompanyCode(savedCompanyCode);
        }

        if (token && user) {
          try {
            // Verify session with backend before navigating to Main
            const meRes = await api.get("/auth/me");
            if (meRes.data?.data) {
              registerPushToken(true).catch(() => {});
              navigation.reset({
                index: 0,
                routes: [{ name: "Main" }],
              });
              return;
            }
          } catch (verifyErr) {
            if (verifyErr?.response?.status === 401) {
              console.log("[LoginScreen] Session invalid or employee data gone. Resetting to login.");
              await removeSecureToken();
              await AsyncStorage.multiRemove(["user", "userId", "@mobileAccessConfig"]);
              return;
            }
            // If offline / network timeout, allow access with cached session
            registerPushToken(true).catch(() => {});
            navigation.reset({
              index: 0,
              routes: [{ name: "Main" }],
            });
            return;
          }
        }
      } catch (e) { }
    };
    checkLogin();
  }, []);

  const handleLogin = async () => {
    Keyboard.dismiss();
    const trimmedCode = companyCode.trim().toUpperCase();
    const trimmedId = identifier.trim();
    const trimmedPass = password.trim();

    if (!trimmedCode) {
      setToast({
        show: true,
        message: "Please enter your Company Code (e.g. TCSL)",
        type: "error",
      });
      setTimeout(() => setToast((prev) => ({ ...prev, show: false })), 2500);
      return;
    }

    if (!trimmedId) {
      setToast({
        show: true,
        message: "Please enter your mobile number",
        type: "error",
      });
      setTimeout(() => setToast((prev) => ({ ...prev, show: false })), 2500);
      return;
    }

    if (trimmedId.length !== 10) {
      setToast({
        show: true,
        message: "Mobile number must be exactly 10 digits",
        type: "error",
      });
      setTimeout(() => setToast((prev) => ({ ...prev, show: false })), 2500);
      return;
    }

    if (!trimmedPass) {
      setToast({
        show: true,
        message: "Please enter your password",
        type: "error",
      });
      setTimeout(() => setToast((prev) => ({ ...prev, show: false })), 2500);
      return;
    }

    setLoading(true);
    try {
      let deviceId = "simulator_fallback_id";
      try {
        if (Platform.OS === "android") {
          deviceId = Application.getAndroidId() || "android_fallback";
        } else if (Platform.OS === "ios") {
          deviceId =
            (await Application.getIosIdForVendorAsync()) || "ios_fallback";
        }
      } catch (deviceErr) {
        console.log("Error retrieving device ID:", deviceErr.message);
      }

      const res = await api.post("/auth/login", {
        companyCode: trimmedCode,
        identifier: trimmedId,
        password: trimmedPass,
        deviceId,
        clientType: "mobile",
        appVersion: require("expo-constants").default?.expoConfig?.version || "1.0.1",
        appBuild: String(require("expo-constants").default?.expoConfig?.android?.versionCode || "2"),
      });
      const { token, user } = res.data;

      const { setSecureToken } = require("../utils/secureStorage");
      await setSecureToken(token);
      await AsyncStorage.setItem("user", JSON.stringify(user));
      await AsyncStorage.setItem("userId", user._id || user.id);
      await AsyncStorage.setItem("companyCode", trimmedCode);

      // Re-authenticate the socket (it may have connected on the login screen without a token),
      // so server-side personal rooms (restart_tracking, punch-out stop, badges) reach this device.
      try {
        const socket = require("../socket").default;
        if (socket) {
          socket.disconnect();
          socket.connect();
        }
      } catch (_) { }

      // Fetch mobile access config from server
      let mobileAccess = { loginAllowed: true, trackingEnabled: true, allowedScreens: [], blockedScreens: [] };
      try {
        const accessRes = await api.get("/mobile-config/my-access");
        if (accessRes.data?.success && accessRes.data?.data) {
          mobileAccess = accessRes.data.data;
        }
      } catch (accessErr) {
        console.warn("[LoginScreen] Failed to fetch mobile access config:", accessErr?.message);
      }

      // Store mobile access config for DashboardScreen, HRScreen, App.js
      await AsyncStorage.setItem("@mobileAccessConfig", JSON.stringify(mobileAccess));

      registerPushToken(true).catch(() => { });

      // Only initialize tracking if it's enabled for this user
      if (mobileAccess.trackingEnabled !== false) {
        try {
          const { initializeTracking } = require("../services/trackingManager");
          await initializeTracking();
        } catch (trackInitErr) {
          console.warn(
            "[LoginScreen] Failed to trigger tracking initialization:",
            trackInitErr.message,
          );
        }
      } else {
        console.log("[LoginScreen] Tracking is disabled for this user by admin config.");
      }

      setToast({
        show: true,
        message: `Welcome back, ${user.name}!`,
        type: "success",
      });
      setTimeout(() => {
        setToast((prev) => ({ ...prev, show: false }));
        navigation.reset({
          index: 0,
          routes: [{ name: "Main" }],
        });
      }, 1500);
    } catch (err) {
      console.log("[LoginScreen] Login error:", err?.message, err?.code);
      if (!err.response) {
        const NetInfo = require("@react-native-community/netinfo").default;
        const net = await NetInfo.fetch().catch(() => null);
        const isOffline = net && (net.isConnected === false || net.isInternetReachable === false);
        const isTimeout = err?.code === 'ECONNABORTED' || (err?.message && err.message.toLowerCase().includes('timeout'));
        setToast({
          show: true,
          message: isTimeout
            ? "Server is waking up (cloud spin-up). Please retry in a few seconds."
            : isOffline
            ? "No internet connection. Please check your mobile data or Wi-Fi."
            : "Unable to reach server. Please check your internet connection and retry.",
          type: "error",
        });
      } else {
        const msg =
          err.response?.data?.message ||
          "Login failed. Please check your credentials.";
        setToast({ show: true, message: msg, type: "error" });
      }
      setTimeout(() => setToast((prev) => ({ ...prev, show: false })), 4000);
    } finally {
      setLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      className="flex-1 bg-slate-50"
    >
      <StatusBar barStyle="dark-content" />
      <ScrollView
        contentContainerStyle={{ flexGrow: 1 }}
        keyboardShouldPersistTaps="always"
        className="flex-1 px-8 pt-10 pb-8"
      >
        <View className="flex-1 justify-between py-4">
          <View>
            <View className="mb-6 items-center justify-center">
              <Image source={require("../../assets/favicon.png")} style={{ width: 88, height: 88, marginBottom: 12 }} resizeMode="contain" />
              <Text className="text-3xl font-extrabold text-slate-900 tracking-tight text-center">
                Sign In
              </Text>
              <Text className="text-sm text-slate-500 mt-1 font-semibold text-center px-2">
                Enter your company code and credentials to access your HRMS workspace
              </Text>
            </View>

            <View className="gap-4">
              <View>
                <Text className="text-[10px] font-extrabold text-slate-400 tracking-widest mb-1.5 ml-1">
                  Company Code (e.g. TCSL)
                </Text>
                <View className="flex-row items-center bg-white rounded-2xl px-5 h-16 border border-slate-200 shadow-sm">
                  <Building size={20} color="#4f46e5" />
                  <TextInput
                    className="flex-1 ml-3 text-base font-bold text-slate-900 tracking-widest"
                    placeholder="ENTER COMPANY CODE"
                    value={companyCode}
                    onChangeText={(val) => setCompanyCode(val.toUpperCase())}
                    autoCapitalize="characters"
                    autoCorrect={false}
                    returnKeyType="next"
                    onSubmitEditing={() => mobileInputRef.current?.focus()}
                    placeholderTextColor="#cbd5e1"
                  />
                </View>
              </View>

              <View>
                <Text className="text-[10px] font-extrabold text-slate-400 tracking-widest mb-1.5 ml-1">
                  Mobile Number
                </Text>
                <View className="flex-row items-center bg-white rounded-2xl px-5 h-16 border border-slate-200 shadow-sm">
                  <Phone size={20} color="#64748b" />
                  <TextInput
                    ref={mobileInputRef}
                    className="flex-1 ml-3 text-base font-bold text-slate-800"
                    placeholder="Enter 10-digit mobile number"
                    value={identifier}
                    onChangeText={(val) => setIdentifier(val.replace(/\D/g, '').slice(0, 10))}
                    keyboardType="phone-pad"
                    maxLength={10}
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="next"
                    onSubmitEditing={() => passwordInputRef.current?.focus()}
                    placeholderTextColor="#cbd5e1"
                  />
                </View>
              </View>

              <View>
                <Text className="text-[10px] font-extrabold text-slate-400 tracking-widest mb-1.5 ml-1">
                  Password
                </Text>
                <View className="flex-row items-center bg-white rounded-2xl px-5 h-16 border border-slate-200 shadow-sm">
                  <KeyRound size={20} color="#64748b" />
                  <TextInput
                    ref={passwordInputRef}
                    className="flex-1 ml-3 text-base font-bold text-slate-800"
                    placeholder="••••••••"
                    value={password}
                    onChangeText={setPassword}
                    secureTextEntry={!showPassword}
                    returnKeyType="done"
                    onSubmitEditing={handleLogin}
                    placeholderTextColor="#cbd5e1"
                  />
                  <TouchableOpacity
                    onPress={() => setShowPassword(!showPassword)}
                    className="p-2"
                  >
                    {showPassword ? (
                      <EyeOff size={20} color="#94a3b8" />
                    ) : (
                      <Eye size={20} color="#94a3b8" />
                    )}
                  </TouchableOpacity>
                </View>
              </View>

              <Pressable
                className="bg-indigo-600 shadow-lg shadow-indigo-200 h-16 rounded-2xl flex-row justify-center items-center mt-2"
                style={({ pressed }) => ({
                  backgroundColor: pressed ? "#4338ca" : "#4f46e5",
                  height: 64,
                  borderRadius: 16,
                  flexDirection: "row",
                  justifyContent: "center",
                  alignItems: "center",
                  marginTop: 8,
                  opacity: pressed ? 0.85 : 1,
                })}
                onPress={handleLogin}
                disabled={loading}
                hitSlop={{ top: 15, bottom: 15, left: 15, right: 15 }}
              >
                {loading ? (
                  <ActivityIndicator color="white" />
                ) : (
                  <View pointerEvents="none" className="flex-row items-center justify-center">
                    <Text
                      className="text-white text-base font-bold mr-3"
                      style={{ color: "#ffffff", fontSize: 16, fontWeight: "700", marginRight: 12 }}
                    >
                      Sign In
                    </Text>
                    <ChevronRight size={18} color="white" />
                  </View>
                )}
              </Pressable>
            </View>
          </View>

          <View className="items-center pt-8 pb-4">
            <TouchableOpacity
              onPress={() => setShowAdminModal(true)}
              className="items-center active:opacity-70"
            >
              <Text className="text-slate-400 font-bold text-sm">
                Need help? Contact Admin
              </Text>
            </TouchableOpacity>
            <View className="flex-row items-center justify-center mt-3">
              <TouchableOpacity onPress={() => Linking.openURL("https://www.gatimaan.io/privacy-policy")}>
                <Text className="text-indigo-600 text-[11px] font-bold underline">Privacy Policy</Text>
              </TouchableOpacity>
            </View>
            <Text className="text-slate-300 text-[10px] mt-2 font-bold tracking-widest">
              Gatimaan © 2026 v{require("expo-constants").default?.expoConfig?.version || "1.0.1"}
            </Text>
          </View>
        </View>
      </ScrollView>

      <Modal visible={showAdminModal} transparent animationType="fade">
        <View className="flex-1 bg-black/60 justify-center items-center px-8">
          <View className="bg-white w-full rounded-[32px] p-8 shadow-2xl relative overflow-hidden">
            <View className="absolute top-0 right-0 w-32 h-32 bg-indigo-50/50 rounded-bl-full -mr-16 -mt-16" />

            <View className="flex-row justify-between items-center mb-8 relative">
              <View className="w-12 h-12 bg-indigo-100 rounded-2xl items-center justify-center">
                <ShieldCheck size={24} color="#4f46e5" />
              </View>
              <TouchableOpacity
                onPress={() => setShowAdminModal(false)}
                className="bg-slate-100 p-2 rounded-full"
              >
                <X size={20} color="#64748b" />
              </TouchableOpacity>
            </View>

            <Text className="text-2xl font-bold text-slate-800 mb-2">
              Admin Support
            </Text>
            <Text className="text-slate-500 font-bold text-sm mb-8">
              Please contact your company administrator for account setup or technical assistance.
            </Text>

            <View className="gap-4">
              <View className="flex-row items-center bg-slate-50 p-5 rounded-2xl border border-slate-100">
                <View className="w-10 h-10 bg-white rounded-xl items-center justify-center shadow-sm">
                  <Mail size={18} color="#4f46e5" />
                </View>
                <View className="ml-4">
                  <Text className="text-[10px] font-bold text-slate-400 tracking-widest">
                    Support Email
                  </Text>
                  <Text className="text-slate-800 font-bold text-sm">
                    sales@trucode.in
                  </Text>
                </View>
              </View>

              <View className="flex-row items-center bg-slate-50 p-5 rounded-2xl border border-slate-100">
                <View className="w-10 h-10 bg-white rounded-xl items-center justify-center shadow-sm">
                  <Phone size={18} color="#0ea5e9" />
                </View>
                <View className="ml-4">
                  <Text className="text-[10px] font-bold text-slate-400 tracking-widest">
                    Contact Number
                  </Text>
                  <Text className="text-slate-800 font-bold text-sm">
                    +91 9665749595
                  </Text>
                </View>
              </View>
            </View>
          </View>
        </View>
      </Modal>

      {toast.show && (
        <View
          className={`absolute bottom-10 left-6 right-6 p-4 rounded-2xl shadow-2xl flex-row items-center border ${toast.type === "success" ? "bg-emerald-500 border-emerald-400" : "bg-rose-500 border-rose-400"}`}
        >
          <Text className="text-white font-bold text-sm text-center flex-1">
            {toast.message}
          </Text>
        </View>
      )}
    </KeyboardAvoidingView>
  );
};

export default LoginScreen;
