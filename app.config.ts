import type { ConfigContext, ExpoConfig } from 'expo/config';
import { withGradleProperties } from 'expo/config-plugins';

export default ({ config }: ConfigContext): ExpoConfig => {
  const development = process.env.LIFE_ANDROID_VARIANT === 'development';
  const samsung = process.env.LIFE_ANDROID_TARGET === 'samsung';
  const developmentSlug = process.env.LIFE_EXPO_SLUG?.trim();
  const existingPackage = process.env.LIFE_ANDROID_PACKAGE?.trim();
  const app: ExpoConfig = {
    ...config,
    name: development ? 'Life Dev' : config.name,
    slug: developmentSlug || config.slug,
    scheme: development ? 'life-mobile-dev' : config.scheme,
    android: {
      ...config.android,
      package: development ? 'app.lifemobile.android.dev' : existingPackage || config.android?.package,
      // SYSTEM_ALERT_WINDOW stays in every variant: the alarm module needs it
      // to open its screen over the lock screen from the background.
      // Photos come from Android's photo picker, which needs no permission. The
      // picker library also declares the camera, which the app never opens.
      blockedPermissions: [...(config.android?.blockedPermissions ?? []), 'android.permission.CAMERA'],
    },
    plugins: [...(config.plugins ?? []), ['expo-dev-client', { addGeneratedScheme: development }]],
  };

  if (!samsung) return app;

  return withGradleProperties(app, mod => {
    const overrides = {
      reactNativeArchitectures: 'arm64-v8a',
      'org.gradle.caching': 'true',
    };
    mod.modResults = [
      ...mod.modResults.filter(item => item.type !== 'property' || !Object.hasOwn(overrides, item.key)),
      ...Object.entries(overrides).map(([key, value]) => ({ type: 'property' as const, key, value })),
    ];
    return mod;
  });
};
