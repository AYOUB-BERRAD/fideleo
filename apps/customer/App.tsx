import { View, Text } from 'react-native';
export default function App() {
  return (
    <View style={{ flex: 1, justifyContent: 'center', padding: 24 }}>
      <Text accessibilityRole="header">Fideleo</Text>
      <Text>Socle de développement — aucun compte ou programme connecté.</Text>
    </View>
  );
}
