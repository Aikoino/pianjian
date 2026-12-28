import { Buffer } from 'buffer';
global.Buffer = Buffer;

import React, { useEffect, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import { NavigationContainer } from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { ActivityIndicator, AppState, Text } from 'react-native';
import HomeScreen from './src/screens/HomeScreen';
import SyncScreen from './src/screens/SyncScreen';
import notesStore from './src/store/notesStore';
import * as syncManager from './src/sync/syncManager';
import { requestPermission } from './src/utils/notifications';
import { checkForUpdate } from './src/utils/update';

const Tab = createBottomTabNavigator();

export default function App() {
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState(null);
  useEffect(() => {
    notesStore.loadNotes().then(() => setReady(true)).catch(error => setLoadError(error.message));
    const unsubSync = syncManager.init();
    requestPermission();
    const updateTimer = setTimeout(checkForUpdate, 3000);
    return () => {
      clearTimeout(updateTimer);
      unsubSync();
    };
  }, []);

  useEffect(() => {
    if (!ready) return;
    const subscription = AppState.addEventListener('change', status => {
      if (status === 'background') notesStore.saveNotesImmediate();
    });
    return () => subscription.remove();
  }, [ready]);

  if (loadError) return <Text>便签读取失败，请重新打开应用。{loadError}</Text>;
  if (!ready) return <ActivityIndicator />;

  return (
    <NavigationContainer>
      <Tab.Navigator
        screenOptions={{
          headerShown: false,
          tabBarActiveTintColor: '#1a73e8',
          tabBarInactiveTintColor: '#999',
          tabBarStyle: { height: 56, paddingBottom: 6 },
        }}
      >
        <Tab.Screen
          name="Home"
          component={HomeScreen}
          options={{
            title: '便签',
            tabBarIcon: ({ color }) => <Text style={{ fontSize: 20, color }}>📝</Text>,
          }}
        />
        <Tab.Screen
          name="Sync"
          component={SyncScreen}
          options={{
            title: '同步',
            tabBarIcon: ({ color }) => <Text style={{ fontSize: 20, color }}>🔗</Text>,
          }}
        />
      </Tab.Navigator>
      <StatusBar style="dark" />
    </NavigationContainer>
  );
}
