module.exports = {
  packagerConfig: {
    name: 'MusiKey',
    executableName: 'musikey',
    icon: './assets/icon',
    asar: true,
    appBundleId: 'com.musikey.app',
    appCategoryType: 'public.app-category.utilities',
  },
  // argon2 comes ready-built for every platform, so nothing needs compiling
  rebuildConfig: { onlyModules: [] },
  makers: [
    {
      name: '@electron-forge/maker-zip',
      platforms: ['darwin', 'linux', 'win32'],
    },
    {
      name: '@electron-forge/maker-deb',
      config: {
        options: {
          maintainer: 'Graham Hartridge',
          homepage: 'https://github.com/GrahamHartridge/MusiKey',
          description: 'Sign in by playing a tune only you know',
          section: 'utils',
          categories: ['Utility', 'Security'],
        },
      },
    },
  ],
};
