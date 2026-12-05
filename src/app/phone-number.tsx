import { router } from "expo-router";
import { PhoneRegistration } from "@/components/PhoneRegistration";
import { useAccount } from "@/lib/useAccount";
import { savePhone } from "@/services/callerId";

/** Add or change the registered number, opened from Settings. */
export default function PhoneNumberScreen() {
  const { phone } = useAccount();
  return (
    <PhoneRegistration
      initial={phone}
      title={phone ? "Change your phone number" : "Register your phone number"}
      subtitle={
        phone
          ? "A new number has to be verified as your caller ID again before you can call."
          : "The number you'll be dialing from. Leads will see it when you call."
      }
      submitLabel="Save"
      onSubmit={(e164) => {
        void savePhone(e164);
        router.back();
      }}
      onSkip={() => router.back()}
      skipLabel="Cancel"
    />
  );
}
