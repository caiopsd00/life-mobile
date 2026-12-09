import type { ConfigContext, ExpoConfig } from 'expo/config';

export default ({ config }: ConfigContext): ExpoConfig => {
  const developmentSlug = process.env.LIFE_EXPO_SLUG?.trim();
  const existingPackage = process.env.LIFE_ANDROID_PACKAGE?.trim();
  return {
    ...config,
    slug: developmentSlug || config.slug,
    android: { ...config.android, package: existingPackage || config.android?.package },
  };
};
