import { useState } from "react";
import {
  Image,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Redirect } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";
import { colors } from "@/constants/theme";
import { useSession } from "@/lib/session";
import { Banner, Field, PrimaryButton } from "@/components/ui";

export default function LoginScreen() {
  const { user, signIn } = useSession();
  const [mobile, setMobile] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  if (user) return <Redirect href="/(tabs)/users" />;

  const submit = async () => {
    const digits = mobile.replace(/\D/g, "");
    if (digits.length !== 10) {
      setError("Enter a 10-digit mobile number.");
      return;
    }
    if (password.trim().length < 4) {
      setError("Enter your admin password.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await signIn(digits, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign in failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <LinearGradient colors={[colors.primaryDark, colors.primary]} style={{ flex: 1 }}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
          <Image source={require("../assets/logo.png")} style={styles.logo} />
          <Text style={styles.title}>Admin - Apna Rojgar</Text>
          <Text style={styles.subtitle}>Sign in with your admin mobile and password.</Text>
          <View style={styles.card}>
            <Field
              label="Admin mobile"
              value={mobile}
              onChangeText={setMobile}
              placeholder="10-digit mobile"
              keyboardType="phone-pad"
            />
            <Field
              label="Password"
              value={password}
              onChangeText={setPassword}
              placeholder="Admin password"
              secureTextEntry
            />
            {error ? <Banner text={error} /> : null}
            <PrimaryButton label={busy ? "Please wait…" : "Sign in"} onPress={submit} disabled={busy} />
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, justifyContent: "center", padding: 24, gap: 12 },
  logo: { width: 84, height: 84, alignSelf: "center", borderRadius: 20, backgroundColor: "#fff" },
  title: { color: "#fff", fontSize: 28, fontWeight: "800", textAlign: "center" },
  subtitle: { color: "#dbe4ff", textAlign: "center", marginBottom: 8 },
  card: { backgroundColor: "#fff", borderRadius: 24, padding: 18, gap: 14 },
});
