{
  description = "Omni Browser — NixOS Flake (Haswell i965 VA-API Bridge, Dual-GPU Runtime Wrapper, Omni-Helium, NixOS Module & DevShells)";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    nixpkgs-x86-darwin.url = "github:NixOS/nixpkgs/nixos-26.05";
    # Keep helium-browser-nix-flake's own nixpkgs lock (no follows) so Nix reuses
    # the cached /nix/store/kld2x3hinbvjj9a8234478x3m6lyml0y-helium-0.22.5.1 binary.
    helium-browser-nix-flake.url = "github:schembriaiden/helium-browser-nix-flake/449c7ce94f72f551faa9ed7f6ccb350a8f4d1487";
  };

  outputs = { self, nixpkgs, nixpkgs-x86-darwin, helium-browser-nix-flake }:
    let
      allSystems = [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];
      pkgsFor = system:
        if system == "x86_64-darwin" then
          nixpkgs-x86-darwin.legacyPackages.${system}
        else
          nixpkgs.legacyPackages.${system};
      forAllSystems = f: nixpkgs.lib.genAttrs allSystems (system: f (pkgsFor system));

      mkHaswellVaapiBridge = pkgs:
        let
          bridgeSrc = pkgs.writeText "omni_i965_vaapi_bridge.c" ''
            #define _GNU_SOURCE
            #include <dlfcn.h>
            #include <drm_fourcc.h>
            #include <stdint.h>
            #include <stdio.h>
            #include <stdlib.h>
            #include <string.h>
            #include <va/va.h>
            #include <va/va_drmcommon.h>

            typedef void *(*dlsym_fn)(void *, const char *);
            typedef const char *(*vaQueryVendorString_fn)(VADisplay);
            typedef VAStatus (*vaQuerySurfaceAttributes_fn)(VADisplay,
                                                            VAConfigID,
                                                            VASurfaceAttrib *,
                                                            unsigned int *);
            typedef VAStatus (*vaCreateSurfaces_fn)(VADisplay,
                                                    unsigned int,
                                                    unsigned int,
                                                    unsigned int,
                                                    VASurfaceID *,
                                                    unsigned int,
                                                    VASurfaceAttrib *,
                                                    unsigned int);
            typedef VAStatus (*vaExportSurfaceHandle_fn)(VADisplay,
                                                         VASurfaceID,
                                                         uint32_t,
                                                         uint32_t,
                                                         void *);

            static dlsym_fn g_real_dlsym = NULL;
            static vaQueryVendorString_fn g_real_vaQueryVendorString = NULL;
            static vaQuerySurfaceAttributes_fn g_real_vaQuerySurfaceAttributes = NULL;
            static vaCreateSurfaces_fn g_real_vaCreateSurfaces = NULL;
            static vaExportSurfaceHandle_fn g_real_vaExportSurfaceHandle = NULL;

            static unsigned long g_dlsym_hooks = 0;
            static unsigned long g_query_calls = 0;
            static unsigned long g_query_rewrites = 0;
            static unsigned long g_create_calls = 0;
            static unsigned long g_create_rewrites = 0;
            static unsigned long g_export_calls = 0;
            static unsigned long g_export_rewrites = 0;

            static int debug_enabled(void) {
              static int cached = -1;
              int v = __atomic_load_n(&cached, __ATOMIC_RELAXED);
              if (v < 0) {
                const char *env = getenv("OMNI_VAAPI_BRIDGE_DEBUG");
                v = (env && (env[0] == '1' || env[0] == 'y' || env[0] == 'Y' ||
                             env[0] == 't' || env[0] == 'T'))
                        ? 1
                        : 0;
                __atomic_store_n(&cached, v, __ATOMIC_RELAXED);
              }
              return v;
            }

            static dlsym_fn resolve_real_dlsym(void) {
              dlsym_fn fn = __atomic_load_n(&g_real_dlsym, __ATOMIC_ACQUIRE);
              if (fn) {
                return fn;
              }
              fn = (dlsym_fn)dlvsym(RTLD_NEXT, "dlsym", "GLIBC_2.34");
              if (!fn) {
                fn = (dlsym_fn)dlvsym(RTLD_NEXT, "dlsym", "GLIBC_2.2.5");
              }
              if (fn) {
                __atomic_store_n(&g_real_dlsym, fn, __ATOMIC_RELEASE);
              }
              return fn;
            }

            static int is_i965_display(VADisplay dpy) {
              if (!dpy) {
                return 0;
              }
              vaQueryVendorString_fn qfn =
                  __atomic_load_n(&g_real_vaQueryVendorString, __ATOMIC_ACQUIRE);
              if (!qfn) {
                dlsym_fn rsym = resolve_real_dlsym();
                if (rsym) {
                  qfn = (vaQueryVendorString_fn)rsym(RTLD_NEXT, "vaQueryVendorString");
                  if (!qfn) {
                    qfn = (vaQueryVendorString_fn)rsym(RTLD_DEFAULT, "vaQueryVendorString");
                  }
                  if (qfn) {
                    __atomic_store_n(&g_real_vaQueryVendorString, qfn, __ATOMIC_RELEASE);
                  }
                }
              }
              if (!qfn) {
                return 0;
              }
              const char *vendor = qfn(dpy);
              if (!vendor || strstr(vendor, "i965") == NULL) {
                return 0;
              }
              const char *dash = strstr(vendor, " - ");
              if (dash) {
                int maj = 0, min = 0, pat = 0;
                int parsed = sscanf(dash + 3, "%d.%d.%d", &maj, &min, &pat);
                if (parsed >= 2 &&
                    (maj > 2 || (maj == 2 && (min > 4 || (min == 4 && parsed == 3 && pat >= 5))))) {
                  static int logged_modern = 0;
                  if (debug_enabled() &&
                      __atomic_exchange_n(&logged_modern, 1, __ATOMIC_RELAXED) == 0) {
                    fprintf(stderr,
                            "[omni-i965-vaapi-bridge] modern i965 %d.%d.%d detected "
                            "(%s) - native ARGB passthrough enabled\n",
                            maj, min, pat, vendor);
                    fflush(stderr);
                  }
                  return 0;
                }
              }
              return 1;
            }

            VAStatus vaQuerySurfaceAttributes(VADisplay dpy,
                                              VAConfigID config,
                                              VASurfaceAttrib *attrib_list,
                                              unsigned int *num_attribs) {
              vaQuerySurfaceAttributes_fn real_fn =
                  __atomic_load_n(&g_real_vaQuerySurfaceAttributes, __ATOMIC_ACQUIRE);
              if (!real_fn) {
                dlsym_fn rsym = resolve_real_dlsym();
                if (rsym) {
                  void *p = rsym(RTLD_NEXT, "vaQuerySurfaceAttributes");
                  if (p && p != (void *)&vaQuerySurfaceAttributes) {
                    real_fn = (vaQuerySurfaceAttributes_fn)p;
                    __atomic_store_n(&g_real_vaQuerySurfaceAttributes, real_fn,
                                     __ATOMIC_RELEASE);
                  }
                }
              }
              if (!real_fn) {
                return VA_STATUS_ERROR_UNKNOWN;
              }

              unsigned long calls = __atomic_add_fetch(&g_query_calls, 1, __ATOMIC_RELAXED);
              VAStatus st = real_fn(dpy, config, attrib_list, num_attribs);

              if (st == VA_STATUS_SUCCESS && attrib_list != NULL && num_attribs != NULL &&
                  *num_attribs > 0 && is_i965_display(dpy)) {
                for (unsigned int i = 0; i < *num_attribs; ++i) {
                  if (attrib_list[i].type == VASurfaceAttribPixelFormat) {
                    uint32_t pf = (uint32_t)attrib_list[i].value.value.i;
                    if (pf == VA_FOURCC_BGRA) {
                      attrib_list[i].value.value.i = (int32_t)VA_FOURCC_ARGB;
                      unsigned long rw =
                          __atomic_add_fetch(&g_query_rewrites, 1, __ATOMIC_RELAXED);
                      if (debug_enabled() && rw <= 16) {
                        fprintf(stderr,
                                "[omni-i965-vaapi-bridge] vaQuerySurfaceAttributes rewrite #%lu "
                                "(calls=%lu BGRA->ARGB)\n",
                                rw, calls);
                        fflush(stderr);
                      }
                    }
                  }
                }
              }

              return st;
            }

            VAStatus vaCreateSurfaces(VADisplay dpy,
                                      unsigned int format,
                                      unsigned int width,
                                      unsigned int height,
                                      VASurfaceID *surfaces,
                                      unsigned int num_surfaces,
                                      VASurfaceAttrib *attrib_list,
                                      unsigned int num_attribs) {
              vaCreateSurfaces_fn real_fn =
                  __atomic_load_n(&g_real_vaCreateSurfaces, __ATOMIC_ACQUIRE);
              if (!real_fn) {
                dlsym_fn rsym = resolve_real_dlsym();
                if (rsym) {
                  void *p = rsym(RTLD_NEXT, "vaCreateSurfaces");
                  if (p && p != (void *)&vaCreateSurfaces) {
                    real_fn = (vaCreateSurfaces_fn)p;
                    __atomic_store_n(&g_real_vaCreateSurfaces, real_fn, __ATOMIC_RELEASE);
                  }
                }
              }
              if (!real_fn) {
                return VA_STATUS_ERROR_UNKNOWN;
              }

              unsigned long calls = __atomic_add_fetch(&g_create_calls, 1, __ATOMIC_RELAXED);

              if (is_i965_display(dpy) &&
                  (format == VA_RT_FORMAT_RGB32 || format == VA_RT_FORMAT_YUV420)) {
                int has_pixel_format = 0;
                int has_ext_buf = 0;
                int needs_fourcc_rewrite = 0;
                for (unsigned int i = 0; i < num_attribs && attrib_list != NULL; ++i) {
                  if (attrib_list[i].type == VASurfaceAttribExternalBufferDescriptor ||
                      attrib_list[i].type == VASurfaceAttribMemoryType) {
                    has_ext_buf = 1;
                  }
                  if (attrib_list[i].type == VASurfaceAttribPixelFormat) {
                    has_pixel_format = 1;
                    uint32_t pf = (uint32_t)attrib_list[i].value.value.i;
                    if (format == VA_RT_FORMAT_RGB32 &&
                        (pf == VA_FOURCC_ARGB || pf == VA_FOURCC_XRGB)) {
                      needs_fourcc_rewrite = 1;
                    }
                  }
                }

                int inject_eager_pf = (!has_ext_buf && !has_pixel_format);
                if (needs_fourcc_rewrite || inject_eager_pf) {
                  unsigned int new_count = num_attribs + (inject_eager_pf ? 1u : 0u);
                  VASurfaceAttrib stack_attribs[16];
                  VASurfaceAttrib *copy =
                      (new_count <= 16)
                          ? stack_attribs
                          : (VASurfaceAttrib *)malloc(sizeof(VASurfaceAttrib) * new_count);
                  if (copy) {
                    if (num_attribs > 0 && attrib_list != NULL) {
                      memcpy(copy, attrib_list, sizeof(VASurfaceAttrib) * num_attribs);
                    }
                    if (needs_fourcc_rewrite) {
                      for (unsigned int i = 0; i < num_attribs; ++i) {
                        if (copy[i].type == VASurfaceAttribPixelFormat) {
                          uint32_t pf = (uint32_t)copy[i].value.value.i;
                          if (pf == VA_FOURCC_ARGB) {
                            copy[i].value.value.i = (int32_t)VA_FOURCC_BGRA;
                          } else if (pf == VA_FOURCC_XRGB) {
                            copy[i].value.value.i = (int32_t)VA_FOURCC_BGRX;
                          }
                        }
                      }
                    }
                    if (inject_eager_pf) {
                      memset(&copy[num_attribs], 0, sizeof(VASurfaceAttrib));
                      copy[num_attribs].type = VASurfaceAttribPixelFormat;
                      copy[num_attribs].flags = VA_SURFACE_ATTRIB_SETTABLE;
                      copy[num_attribs].value.type = VAGenericValueTypeInteger;
                      copy[num_attribs].value.value.i =
                          (format == VA_RT_FORMAT_RGB32) ? (int32_t)VA_FOURCC_BGRA
                                                         : (int32_t)VA_FOURCC_NV12;
                    }
                    unsigned long rw =
                        __atomic_add_fetch(&g_create_rewrites, 1, __ATOMIC_RELAXED);
                    if (debug_enabled() && (rw <= 12 || (rw % 32) == 0)) {
                      fprintf(stderr,
                              "[omni-i965-vaapi-bridge] vaCreateSurfaces rewrite #%lu "
                              "(calls=%lu fmt=0x%x %ux%u n=%u %s)\n",
                              rw, calls, format, width, height, num_surfaces,
                              inject_eager_pf
                                  ? (format == VA_RT_FORMAT_RGB32 ? "inject+BGRA" : "inject+NV12")
                                  : "ARGB/XRGB->BGRA/BGRX");
                      fflush(stderr);
                    }
                    VAStatus st = real_fn(dpy, format, width, height, surfaces,
                                          num_surfaces, copy, new_count);
                    if (copy != stack_attribs) {
                      free(copy);
                    }
                    return st;
                  }
                }
              }

              return real_fn(dpy, format, width, height, surfaces, num_surfaces,
                             attrib_list, num_attribs);
            }

            VAStatus vaExportSurfaceHandle(VADisplay dpy,
                                           VASurfaceID surface_id,
                                           uint32_t mem_type,
                                           uint32_t flags,
                                           void *descriptor) {
              vaExportSurfaceHandle_fn real_fn =
                  __atomic_load_n(&g_real_vaExportSurfaceHandle, __ATOMIC_ACQUIRE);
              if (!real_fn) {
                dlsym_fn rsym = resolve_real_dlsym();
                if (rsym) {
                  void *p = rsym(RTLD_NEXT, "vaExportSurfaceHandle");
                  if (p && p != (void *)&vaExportSurfaceHandle) {
                    real_fn = (vaExportSurfaceHandle_fn)p;
                    __atomic_store_n(&g_real_vaExportSurfaceHandle, real_fn,
                                     __ATOMIC_RELEASE);
                  }
                }
              }
              if (!real_fn) {
                return VA_STATUS_ERROR_UNKNOWN;
              }

              unsigned long calls = __atomic_add_fetch(&g_export_calls, 1, __ATOMIC_RELAXED);
              VAStatus st = real_fn(dpy, surface_id, mem_type, flags, descriptor);

              if (st == VA_STATUS_SUCCESS && descriptor != NULL &&
                  (mem_type == VA_SURFACE_ATTRIB_MEM_TYPE_DRM_PRIME_2 ||
                   mem_type == VA_SURFACE_ATTRIB_MEM_TYPE_DRM_PRIME) &&
                  is_i965_display(dpy)) {
                VADRMPRIMESurfaceDescriptor *desc =
                    (VADRMPRIMESurfaceDescriptor *)descriptor;
                if (desc->num_layers >= 1 && desc->num_layers <= 4 &&
                    desc->num_objects >= 1 && desc->num_objects <= 4) {
                  uint32_t orig_fourcc = desc->fourcc;
                  uint32_t drm_fmt = desc->layers[0].drm_format;
                  if (orig_fourcc == VA_FOURCC_BGRA && drm_fmt == DRM_FORMAT_ARGB8888) {
                    desc->fourcc = VA_FOURCC_ARGB;
                    unsigned long rw =
                        __atomic_add_fetch(&g_export_rewrites, 1, __ATOMIC_RELAXED);
                    if (debug_enabled() && (rw <= 12 || (rw % 32) == 0)) {
                      fprintf(stderr,
                              "[omni-i965-vaapi-bridge] vaExportSurfaceHandle rewrite #%lu "
                              "(calls=%lu fourcc=BGRA->ARGB drm_format=AR24 %ux%u)\n",
                              rw, calls, desc->width, desc->height);
                      fflush(stderr);
                    }
                  } else if (orig_fourcc == VA_FOURCC_BGRX &&
                             (drm_fmt == DRM_FORMAT_XRGB8888 ||
                              drm_fmt == DRM_FORMAT_BGRX8888 ||
                              drm_fmt == DRM_FORMAT_RGBX8888)) {
                    desc->fourcc = VA_FOURCC_RGBX;
                    unsigned long rw =
                        __atomic_add_fetch(&g_export_rewrites, 1, __ATOMIC_RELAXED);
                    if (debug_enabled() && (rw <= 12 || (rw % 32) == 0)) {
                      fprintf(stderr,
                              "[omni-i965-vaapi-bridge] vaExportSurfaceHandle rewrite #%lu "
                              "(calls=%lu fourcc=BGRX->RGBX drm_format=0x%08x %ux%u)\n",
                              rw, calls, drm_fmt, desc->width, desc->height);
                      fflush(stderr);
                    }
                  }
                }
              }

              return st;
            }

            static void cache_vendor_fn(dlsym_fn rsym, void *handle) {
              if (!__atomic_load_n(&g_real_vaQueryVendorString, __ATOMIC_ACQUIRE) &&
                  handle != RTLD_DEFAULT) {
                void *q = rsym(handle, "vaQueryVendorString");
                if (q) {
                  __atomic_store_n(&g_real_vaQueryVendorString, (vaQueryVendorString_fn)q,
                                   __ATOMIC_RELEASE);
                }
              }
            }

            void *dlsym(void *handle, const char *symbol) {
              dlsym_fn rsym = resolve_real_dlsym();
              if (!rsym) {
                return NULL;
              }
              void *sym = rsym(handle, symbol);
              if (!sym || !symbol || handle == RTLD_NEXT || symbol[0] != 'v' || symbol[1] != 'a') {
                return sym;
              }

              if (strcmp(symbol, "vaQueryVendorString") == 0) {
                __atomic_store_n(&g_real_vaQueryVendorString, (vaQueryVendorString_fn)sym,
                                 __ATOMIC_RELEASE);
                return sym;
              }

              if (strcmp(symbol, "vaQuerySurfaceAttributes") == 0) {
                if (sym != (void *)&vaQuerySurfaceAttributes) {
                  __atomic_store_n(&g_real_vaQuerySurfaceAttributes,
                                   (vaQuerySurfaceAttributes_fn)sym, __ATOMIC_RELEASE);
                }
                cache_vendor_fn(rsym, handle);
                unsigned long h = __atomic_add_fetch(&g_dlsym_hooks, 1, __ATOMIC_RELAXED);
                if (debug_enabled()) {
                  fprintf(stderr,
                          "[omni-i965-vaapi-bridge] dlsym hooked vaQuerySurfaceAttributes (#%lu)\n",
                          h);
                  fflush(stderr);
                }
                return (void *)&vaQuerySurfaceAttributes;
              }

              if (strcmp(symbol, "vaCreateSurfaces") == 0) {
                if (sym != (void *)&vaCreateSurfaces) {
                  __atomic_store_n(&g_real_vaCreateSurfaces, (vaCreateSurfaces_fn)sym,
                                   __ATOMIC_RELEASE);
                }
                cache_vendor_fn(rsym, handle);
                unsigned long h = __atomic_add_fetch(&g_dlsym_hooks, 1, __ATOMIC_RELAXED);
                if (debug_enabled()) {
                  fprintf(stderr,
                          "[omni-i965-vaapi-bridge] dlsym hooked vaCreateSurfaces (#%lu)\n",
                          h);
                  fflush(stderr);
                }
                return (void *)&vaCreateSurfaces;
              }

              if (strcmp(symbol, "vaExportSurfaceHandle") == 0) {
                if (sym != (void *)&vaExportSurfaceHandle) {
                  __atomic_store_n(&g_real_vaExportSurfaceHandle,
                                   (vaExportSurfaceHandle_fn)sym, __ATOMIC_RELEASE);
                }
                cache_vendor_fn(rsym, handle);
                unsigned long h = __atomic_add_fetch(&g_dlsym_hooks, 1, __ATOMIC_RELAXED);
                if (debug_enabled()) {
                  fprintf(stderr,
                          "[omni-i965-vaapi-bridge] dlsym hooked vaExportSurfaceHandle (#%lu)\n",
                          h);
                  fflush(stderr);
                }
                return (void *)&vaExportSurfaceHandle;
              }

              return sym;
            }

            __attribute__((destructor)) static void omni_vaapi_bridge_fini(void) {
              if (!debug_enabled()) {
                return;
              }
              unsigned long dh = __atomic_load_n(&g_dlsym_hooks, __ATOMIC_RELAXED);
              unsigned long qc = __atomic_load_n(&g_query_calls, __ATOMIC_RELAXED);
              unsigned long qr = __atomic_load_n(&g_query_rewrites, __ATOMIC_RELAXED);
              unsigned long cc = __atomic_load_n(&g_create_calls, __ATOMIC_RELAXED);
              unsigned long cr = __atomic_load_n(&g_create_rewrites, __ATOMIC_RELAXED);
              unsigned long ec = __atomic_load_n(&g_export_calls, __ATOMIC_RELAXED);
              unsigned long er = __atomic_load_n(&g_export_rewrites, __ATOMIC_RELAXED);
              if (dh || qc || qr || cc || cr || ec || er) {
                fprintf(stderr,
                        "[omni-i965-vaapi-bridge] summary dlsym_hooks=%lu "
                        "query_calls=%lu query_rewrites=%lu "
                        "create_calls=%lu create_rewrites=%lu "
                        "export_calls=%lu export_rewrites=%lu\n",
                        dh, qc, qr, cc, cr, ec, er);
                fflush(stderr);
              }
            }
          '';
        in
        pkgs.stdenv.mkDerivation {
          pname = "omni-vaapi-haswell-bridge";
          version = "1.1.0";
          dontUnpack = true;
          nativeBuildInputs = [ pkgs.pkg-config ];
          buildInputs = [ pkgs.libva pkgs.libdrm ];

          buildPhase = ''
            runHook preBuild
            $CC -shared -fPIC -O2 -Wall -Wextra -Werror \
              -Wno-nonnull-compare -fno-delete-null-pointer-checks \
              $(pkg-config --cflags libva libdrm) \
              -o libomni_i965_vaapi_bridge.so \
              ${bridgeSrc} \
              -ldl
            runHook postBuild
          '';

          installPhase = ''
            runHook preInstall
            mkdir -p "$out/lib" "$out/share/omni-vaapi-bridge"
            cp libomni_i965_vaapi_bridge.so "$out/lib/libomni_i965_vaapi_bridge.so"
            cp ${bridgeSrc} "$out/share/omni-vaapi-bridge/omni_i965_vaapi_bridge.c"
            runHook postInstall
          '';

          meta = with pkgs.lib; {
            description = "User-space LD_PRELOAD VA-API bridge for Intel Haswell/Gen6-Gen8 i965 (BGRA<->ARGB + eager BO allocation)";
            platforms = [ "x86_64-linux" ];
          };
        };

      mkOmniBrowserWrapper = pkgs: bridgePkg:
        let
          wrapperScript = pkgs.writeShellScript "omni-browser-unwrapped" ''
            set -euo pipefail

            BRIDGE_SO="${bridgePkg}/lib/libomni_i965_vaapi_bridge.so"
            MESA_EGL="/run/opengl-driver/share/glvnd/egl_vendor.d/50_mesa.json"
            HASWELL_VAAPI_DIR="${pkgs.intel-vaapi-driver}/lib/dri"

            # Ensure NixOS OpenGL/VA-API DRI drivers & TLS CA certificates are always discoverable
            export LIBVA_DRIVERS_PATH="''${LIBVA_DRIVERS_PATH:-/run/opengl-driver/lib/dri:/run/opengl-driver-32/lib/dri}"
            if [[ -z "''${SSL_CERT_FILE:-}" ]]; then
              for ca_file in /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-bundle.crt; do
                if [[ -f "$ca_file" ]]; then
                  export SSL_CERT_FILE="$ca_file"
                  export NIX_SSL_CERT_FILE="''${NIX_SSL_CERT_FILE:-$ca_file}"
                  break
                fi
              done
            fi

            # Detect Dual-GPU (Intel i915/xe + NVIDIA/nouveau) and Intel PCI generation
            HAS_INTEL=0
            HAS_NVIDIA=0
            INTEL_BOOT_VGA=0
            INTEL_DEV_ID=""
            INTEL_RENDER_NODE=""

            for card in /sys/class/drm/card[0-9]*; do
              [[ -e "$card/device/driver" ]] || continue
              drv="$(basename "$(readlink -f "$card/device/driver")" 2>/dev/null || true)"
              boot_vga="$(cat "$card/device/boot_vga" 2>/dev/null || echo 0)"
              case "$drv" in
                i915|xe)
                  HAS_INTEL=1
                  [[ "$boot_vga" == "1" ]] && INTEL_BOOT_VGA=1
                  if [[ -z "$INTEL_DEV_ID" && -r "$card/device/device" ]]; then
                    INTEL_DEV_ID="$(tr '[:upper:]' '[:lower:]' < "$card/device/device" 2>/dev/null || true)"
                  fi
                  ;;
                nvidia|nouveau)
                  HAS_NVIDIA=1
                  ;;
              esac
            done

            for rnode in /sys/class/drm/renderD*; do
              [[ -e "$rnode/device/driver" ]] || continue
              drv="$(basename "$(readlink -f "$rnode/device/driver")" 2>/dev/null || true)"
              if [[ "$drv" == "i915" || "$drv" == "xe" ]]; then
                INTEL_RENDER_NODE="/dev/dri/$(basename "$rnode")"
                if [[ -z "$INTEL_DEV_ID" && -r "$rnode/device/device" ]]; then
                  INTEL_DEV_ID="$(tr '[:upper:]' '[:lower:]' < "$rnode/device/device" 2>/dev/null || true)"
                fi
                break
              fi
            done

            EXTRA_FLAGS=()

            # Dual-GPU Intel iGPU pin: avoid 10_nvidia.json EGL trap & select Intel render node
            if [[ "$HAS_INTEL" -eq 1 && "$HAS_NVIDIA" -eq 1 ]]; then
              if [[ -f "$MESA_EGL" && -z "''${__EGL_VENDOR_LIBRARY_FILENAMES:-}" ]]; then
                export __EGL_VENDOR_LIBRARY_FILENAMES="$MESA_EGL"
              fi
              RENDER_TARGET="''${INTEL_RENDER_NODE:-/dev/dri/renderD128}"
              EXTRA_FLAGS+=("--render-node-override=''${RENDER_TARGET}")
            elif [[ "$HAS_INTEL" -eq 1 && "$INTEL_BOOT_VGA" -eq 1 && -n "$INTEL_RENDER_NODE" ]]; then
              EXTRA_FLAGS+=("--render-node-override=''${INTEL_RENDER_NODE}")
            fi

            # Intel Gen6-Gen8 (Sandy/Ivy/Haswell/Broadwell) -> i965 + Haswell bridge; Gen9+ -> iHD
            IS_GEN6_TO_8=0
            case "$INTEL_DEV_ID" in
              0x01*|0x04*|0x0a*|0x0c*|0x0d*|0x16*)
                IS_GEN6_TO_8=1
                ;;
            esac

            if [[ "$HAS_INTEL" -eq 1 ]]; then
              if [[ "$IS_GEN6_TO_8" -eq 1 ]]; then
                export LIBVA_DRIVER_NAME="''${LIBVA_DRIVER_NAME:-i965}"
                if [[ "''${OMNI_KEEP_SYSTEM_VAAPI_DRIVER:-0}" != "1" && -d "$HASWELL_VAAPI_DIR" ]]; then
                  case ":''${LIBVA_DRIVERS_PATH}:" in
                    ":''${HASWELL_VAAPI_DIR}:"*) ;;
                    *) export LIBVA_DRIVERS_PATH="''${HASWELL_VAAPI_DIR}:''${LIBVA_DRIVERS_PATH}" ;;
                  esac
                fi
                if [[ "''${OMNI_DISABLE_HASWELL_VAAPI_BRIDGE:-0}" != "1" && -f "$BRIDGE_SO" ]]; then
                  export LD_PRELOAD="''${BRIDGE_SO}''${LD_PRELOAD:+:''${LD_PRELOAD}}"
                fi
                EXTRA_FLAGS+=(
                  "--use-gl=angle"
                  "--use-angle=gl"
                  "--ignore-gpu-blocklist"
                  "--enable-gpu-rasterization"
                  "--num-raster-threads=2"
                  "--disable-features=AcceleratedVideoDecodeLinuxZeroCopyGL,Vulkan"
                  "--enable-features=AcceleratedVideoDecoder,AcceleratedVideoDecodeLinux,AcceleratedVideoDecodeLinuxGL,VaapiIgnoreDriverChecks,CanvasOopRasterization"
                )
              else
                export LIBVA_DRIVER_NAME="''${LIBVA_DRIVER_NAME:-iHD}"
                EXTRA_FLAGS+=(
                  "--ignore-gpu-blocklist"
                  "--enable-gpu-rasterization"
                  "--enable-zero-copy"
                  "--enable-features=AcceleratedVideoDecoder,AcceleratedVideoDecodeLinux,AcceleratedVideoDecodeLinuxGL,AcceleratedVideoDecodeLinuxZeroCopyGL,VaapiIgnoreDriverChecks,CanvasOopRasterization"
                )
              fi
            fi

            # Offload disposable HTTP cache into per-user 0700 tmpfs ($XDG_RUNTIME_DIR) to avoid slow LUKS/ext4 fsync stalls
            if [[ -n "''${XDG_RUNTIME_DIR:-}" && -d "''${XDG_RUNTIME_DIR}" && "''${OMNI_DISABLE_TMPFS_CACHE:-0}" != "1" ]]; then
              HAS_DISK_CACHE_ARG=0
              for arg in "$@"; do
                case "$arg" in
                  --disk-cache-dir=*|--disk-cache-dir) HAS_DISK_CACHE_ARG=1 ;;
                esac
              done
              if [[ "$HAS_DISK_CACHE_ARG" == "0" ]]; then
                mkdir -p "''${XDG_RUNTIME_DIR}/omni-browser-cache" 2>/dev/null || true
                EXTRA_FLAGS+=(
                  "--disk-cache-dir=''${XDG_RUNTIME_DIR}/omni-browser-cache"
                  "--disk-cache-size=268435456"
                )
              fi
            fi

            # fcitx5 IME & Wayland/X11 Ozone integration (ABI-matched GTK3 + Qt6)
            export GTK_IM_MODULE="''${GTK_IM_MODULE:-fcitx}"
            export QT_IM_MODULE="''${QT_IM_MODULE:-fcitx}"
            export XMODIFIERS="''${XMODIFIERS:-@im=fcitx}"
            export INPUT_METHOD="''${INPUT_METHOD:-fcitx}"
            export SDL_IM_MODULE="''${SDL_IM_MODULE:-fcitx}"
            if [[ -r "''${OMNI_GTK3_IMMODULES_CACHE:-}" ]]; then
              export GTK_IM_MODULE_FILE="''${OMNI_GTK3_IMMODULES_CACHE}"
            fi
            if [[ -d "''${OMNI_FCITX5_QT6_PLUGINS:-}" ]]; then
              export QT_PLUGIN_PATH="''${OMNI_FCITX5_QT6_PLUGINS}''${QT_PLUGIN_PATH:+:''${QT_PLUGIN_PATH}}"
            fi
            EXTRA_FLAGS+=("--ozone-platform-hint=auto" "--gtk-version=3")
            if [[ -n "''${WAYLAND_DISPLAY:-}" ]]; then
              EXTRA_FLAGS+=("--enable-wayland-ime" "--wayland-text-input-version=3")
            fi

            # Retina / HiDPI scaling support
            if [[ -n "''${OMNI_DEVICE_SCALE_FACTOR:-}" ]]; then
              EXTRA_FLAGS+=("--force-device-scale-factor=''${OMNI_DEVICE_SCALE_FACTOR}")
            elif [[ -n "''${GDK_SCALE:-}" && "''${GDK_SCALE}" != "1" ]]; then
              EXTRA_FLAGS+=("--force-device-scale-factor=''${GDK_SCALE}")
            elif [[ -n "''${QT_SCALE_FACTOR:-}" && "''${QT_SCALE_FACTOR}" != "1" ]]; then
              EXTRA_FLAGS+=("--force-device-scale-factor=''${QT_SCALE_FACTOR}")
            fi

            # Locate target Omni / Chromium browser binary
            TARGET_BIN="''${OMNI_BROWSER_BIN:-}"
            if [[ -z "$TARGET_BIN" ]]; then
              for candidate in \
                /opt/omni-browser/chrome \
                /opt/omni-browser/omni-browser \
                "$(command -v omni-browser-unwrapped 2>/dev/null || true)" \
                "''${HOME}/.nix-profile/bin/helium" \
                "$(command -v helium 2>/dev/null || true)" \
                "$(command -v brave 2>/dev/null || true)" \
                "$(command -v chromium 2>/dev/null || true)"; do
                if [[ -n "$candidate" && -x "$candidate" ]]; then
                  TARGET_BIN="$candidate"
                  break
                fi
              done
            fi

            if [[ -z "$TARGET_BIN" ]]; then
              echo "ERROR: No Omni Browser / Chromium binary found. Set OMNI_BROWSER_BIN=/path/to/chrome." >&2
              exit 1
            fi

            exec "$TARGET_BIN" "''${EXTRA_FLAGS[@]}" "$@"
          '';
        in
        pkgs.stdenv.mkDerivation {
          pname = "omni-browser-wrapper";
          version = "1.0.0";
          dontUnpack = true;
          nativeBuildInputs = [ pkgs.makeWrapper ];

          installPhase = ''
            runHook preInstall
            mkdir -p "$out/bin" "$out/lib" "$out/share/applications" "$out/share/omni-browser"
            cp "${bridgePkg}/lib/libomni_i965_vaapi_bridge.so" "$out/lib/libomni_i965_vaapi_bridge.so"
            install -m755 "${wrapperScript}" "$out/bin/.omni-browser-inner"

            # Build merged GTK3 immodules.cache containing fcitx5 so GTK3 IME always loads cleanly
            # Note: gtk-query-immodules-3.0 lives in gtk3.dev in Nixpkgs!
            GTK3_QUERY_BIN="${pkgs.gtk3.dev}/bin/gtk-query-immodules-3.0"
            if [[ ! -x "$GTK3_QUERY_BIN" ]]; then
              GTK3_QUERY_BIN="${pkgs.gtk3}/bin/gtk-query-immodules-3.0"
            fi
            test -x "$GTK3_QUERY_BIN"
            "$GTK3_QUERY_BIN" \
              "${pkgs.gtk3}"/lib/gtk-3.0/*/immodules/*.so \
              "${pkgs.fcitx5-gtk}"/lib/gtk-3.0/*/immodules/*.so \
              > "$out/share/omni-browser/gtk3-immodules.cache"
            test -s "$out/share/omni-browser/gtk3-immodules.cache"
            grep -q 'im-fcitx5\.so' "$out/share/omni-browser/gtk3-immodules.cache"

            makeWrapper "$out/bin/.omni-browser-inner" "$out/bin/omni-browser" \
              --prefix PATH : "${pkgs.lib.makeBinPath [ pkgs.coreutils pkgs.gnugrep pkgs.gawk ]}" \
              --suffix PATH : "${pkgs.lib.makeBinPath [ pkgs.tor ]}" \
              --set-default LIBVA_DRIVERS_PATH "/run/opengl-driver/lib/dri:/run/opengl-driver-32/lib/dri" \
              --set-default OMNI_VAAPI_BRIDGE_SO "${bridgePkg}/lib/libomni_i965_vaapi_bridge.so" \
              --set OMNI_GTK3_IMMODULES_CACHE "$out/share/omni-browser/gtk3-immodules.cache" \
              --set OMNI_FCITX5_QT6_PLUGINS "${pkgs.qt6Packages.fcitx5-qt}/lib/qt-6/plugins" \
              --prefix GTK_PATH : "${pkgs.fcitx5-gtk}/lib/gtk-3.0:${pkgs.gtk3}/lib/gtk-3.0" \
              --prefix LD_LIBRARY_PATH : "${pkgs.gtk3}/lib:${pkgs.fcitx5-gtk}/lib:${pkgs.qt6Packages.fcitx5-qt}/lib"

            cat > "$out/share/applications/omni-browser.desktop" <<EOF
            [Desktop Entry]
            Version=1.0
            Name=Omni Browser
            Comment=AI-Native Workspace Browser with Adaptive Hardware Video & Audio Engine
            Exec=$out/bin/omni-browser %U
            Terminal=false
            Type=Application
            Icon=omni-browser
            Categories=Network;WebBrowser;
            MimeType=text/html;text/xml;application/xhtml+xml;x-scheme-handler/http;x-scheme-handler/https;x-scheme-handler/omni;
            StartupNotify=true
            StartupWMClass=omni-browser
            EOF
            runHook postInstall
          '';

          meta = with pkgs.lib; {
            description = "NixOS Dual-GPU & Intel i965/iHD VA-API runtime wrapper for Omni Browser";
            mainProgram = "omni-browser";
            platforms = [ "x86_64-linux" ];
          };
        };

      mkOmniHeliumHwMediaExt = pkgs:
        pkgs.stdenv.mkDerivation {
          pname = "omni-helium-hw-media-ext";
          version = "2.3.0";
          src = ./app/extensions/omni-hw-media-ext;
          dontBuild = true;

          installPhase = ''
            runHook preInstall
            mkdir -p "$out/share/omni-helium/omni-hw-media-ext"
            cp -r ./* "$out/share/omni-helium/omni-hw-media-ext/"
            runHook postInstall
          '';

          meta = with pkgs.lib; {
            description = "Omni MV3 Hardware Media (1080p60 H.264 VA-API), Realtime LAN Camera Guard & Loopback HEVC Bridge extension";
            platforms = [ "x86_64-linux" ];
          };
        };

      mkOmniHevcBridge = pkgs:
        pkgs.stdenv.mkDerivation {
          pname = "omni-hevc-bridge";
          version = "1.0.0";
          src = ./scripts/omni_hevc_bridge.py;
          dontUnpack = true;
          nativeBuildInputs = [ pkgs.makeWrapper ];

          installPhase = ''
            runHook preInstall
            mkdir -p "$out/libexec" "$out/bin"
            install -m755 "$src" "$out/libexec/omni_hevc_bridge.py"
            makeWrapper "${pkgs.python3}/bin/python3" "$out/bin/omni-hevc-bridge" \
              --add-flags "$out/libexec/omni_hevc_bridge.py" \
              --set-default OMNI_HEVC_BRIDGE_FFMPEG "${pkgs.ffmpeg-headless}/bin/ffmpeg" \
              --set-default LIBVA_DRIVERS_PATH "/run/opengl-driver/lib/dri:/run/opengl-driver-32/lib/dri:${pkgs.intel-vaapi-driver}/lib/dri" \
              --set-default LIBVA_DRIVER_NAME "i965"
            runHook postInstall
          '';

          meta = with pkgs.lib; {
            description = "Loopback-only HEVC-to-H.264 VA-API WebSocket bridge (127.0.0.1:19845) for LAN cameras";
            mainProgram = "omni-hevc-bridge";
            platforms = [ "x86_64-linux" ];
          };
        };

      mkOmniViImeExt = pkgs:
        pkgs.stdenv.mkDerivation {
          pname = "omni-vi-ime-ext";
          version = "1.0.0";
          src = ./app/extensions/omni-vi-ime-ext;
          dontBuild = true;

          installPhase = ''
            runHook preInstall
            mkdir -p "$out/share/omni-helium/omni-vi-ime-ext"
            cp -r ./* "$out/share/omni-helium/omni-vi-ime-ext/"
            runHook postInstall
          '';

          meta = with pkgs.lib; {
            description = "Omni MV3 Vietnamese IME (fcitx5-unikey) Cursor Context Tracking & Recomposition Guard";
            platforms = [ "x86_64-linux" ];
          };
        };

      mkOmniSmoothScrollExt = pkgs:
        pkgs.stdenv.mkDerivation {
          pname = "omni-smooth-scroll-ext";
          version = "1.0.1";
          src = ./app/extensions/omni-smooth-scroll-ext;
          dontBuild = true;

          installPhase = ''
            runHook preInstall
            mkdir -p "$out/share/omni-helium/omni-smooth-scroll-ext"
            cp -r ./* "$out/share/omni-helium/omni-smooth-scroll-ext/"
            runHook postInstall
          '';

          meta = with pkgs.lib; {
            description = "Omni MV3 macOS-style Inertial Smooth Scroll for Linux X11";
            platforms = [ "x86_64-linux" ];
          };
        };

      mkOmniTabBadgesExt = pkgs:
        pkgs.stdenv.mkDerivation {
          pname = "omni-tab-badges-ext";
          version = "1.0.0";
          src = ./app/extensions/omni-tab-badges-ext;
          dontBuild = true;

          installPhase = ''
            runHook preInstall
            mkdir -p "$out/share/omni-helium/omni-tab-badges-ext"
            cp -r ./* "$out/share/omni-helium/omni-tab-badges-ext/"
            runHook postInstall
          '';

          meta = with pkgs.lib; {
            description = "Omni MV3 Tab Unread & Notification Badges extension for Helium Browser";
            platforms = [ "x86_64-linux" ];
          };
        };

      mkOmniHeliumOmniboxTabShim = heliumPkgs:
        heliumPkgs.stdenv.mkDerivation {
          pname = "omni-helium-omnibox-tab-shim";
          version = "1.0.0";
          src = ./app/native;
          dontUnpack = true;
          nativeBuildInputs = [ heliumPkgs.pkg-config ];
          buildInputs = [ heliumPkgs.libxcb heliumPkgs.at-spi2-core heliumPkgs.glib ];

          buildPhase = ''
            runHook preBuild
            $CC -shared -fPIC -O2 -Wall -Wextra -Werror \
              $(pkg-config --cflags xcb xcb-xinput atk gobject-2.0) \
              -o libomni_helium_omnibox_tab.so \
              $src/omni_helium_omnibox_tab.c \
              -Wl,--as-needed -ldl
            runHook postBuild
          '';

          installPhase = ''
            runHook preInstall
            mkdir -p "$out/lib" "$out/share/omni-helium-omnibox-tab-shim"
            cp libomni_helium_omnibox_tab.so "$out/lib/libomni_helium_omnibox_tab.so"
            cp "$src/omni_helium_omnibox_tab.c" "$out/share/omni-helium-omnibox-tab-shim/omni_helium_omnibox_tab.c"
            runHook postInstall
          '';

          meta = with heliumPkgs.lib; {
            description = "Omni X11 Omnibox Tab->Enter suggestion navigation shim for Helium Browser";
            platforms = [ "x86_64-linux" ];
          };
        };

      mkOmniHelium = pkgs: heliumPkgs: heliumPkg: bridgePkg: omniHeliumExt: omniViImeExt: omniSmoothScrollExt: omniTabBadgesExt: omniboxTabShim: omniHevcBridge:
        let
          fcitx5Qt = heliumPkgs.qt6Packages.fcitx5-qt;
          fcitx5Gtk = heliumPkgs.fcitx5-gtk;
          heliumGtk3 = heliumPkgs.gtk3;
          heliumWrapperScript = pkgs.writeShellScript "omni-helium-unwrapped" ''
            set -euo pipefail

            HELIUM_BIN="${heliumPkg}/opt/helium/helium"
            BRIDGE_SO="${bridgePkg}/lib/libomni_i965_vaapi_bridge.so"
            OMNIBOX_TAB_SHIM_SO="${omniboxTabShim}/lib/libomni_helium_omnibox_tab.so"
            OMNI_EXT_DIR="${omniHeliumExt}/share/omni-helium/omni-hw-media-ext"
            OMNI_VI_IME_EXT_DIR="${omniViImeExt}/share/omni-helium/omni-vi-ime-ext"
            OMNI_SMOOTH_SCROLL_EXT_DIR="${omniSmoothScrollExt}/share/omni-helium/omni-smooth-scroll-ext"
            OMNI_TAB_BADGES_EXT_DIR="${omniTabBadgesExt}/share/omni-helium/omni-tab-badges-ext"
            OMNI_HEVC_BRIDGE_BIN="${omniHevcBridge}/bin/omni-hevc-bridge"
            MESA_EGL="/run/opengl-driver/share/glvnd/egl_vendor.d/50_mesa.json"
            NVIDIA_EGL="/run/opengl-driver/share/glvnd/egl_vendor.d/10_nvidia.json"
            HASWELL_VAAPI_DIR="${pkgs.intel-vaapi-driver}/lib/dri"
            DEFAULT_VAAPI_DRIVERS="/run/opengl-driver/lib/dri:/run/opengl-driver-32/lib/dri:${pkgs.intel-vaapi-driver}/lib/dri"

            # Source upstream Helium LD_LIBRARY_PATH / QT_PLUGIN_PATH without invoking upstream's exec
            UPSTREAM_ENV="''${OMNI_HELIUM_UPSTREAM_ENV:-}"
            if [[ -n "$UPSTREAM_ENV" && -r "$UPSTREAM_ENV" ]]; then
              set +u
              # shellcheck disable=SC1090
              source "$UPSTREAM_ENV"
              set -u
            fi

            # CRITICAL FIX FOR NIXOS HELIUM FCITX5:
            # 1. Chromium's Linux X11 IME (GtkIMMultiContext / im-fcitx5.so) is implemented exclusively
            #    in GtkUi (libgtk-3.so.0), NOT QtUi (libqt6_shim.so only handles theming/file dialogs).
            #    Upstream Helium's wrapper omits gtk3 from LD_LIBRARY_PATH, causing dlopen("libgtk-3.so.0")
            #    to fail with ENOENT and leaving Helium with zero fcitx5 InputContext on KDE/X11!
            # 2. Bundle ABI-matched gtk3/lib + fcitx5-gtk/lib + fcitx5-qt/lib AND a verified
            #    gtk3-immodules.cache built via gtk3.dev/bin/gtk-query-immodules-3.0.
            export QT_PLUGIN_PATH="${fcitx5Qt}/lib/qt-6/plugins''${QT_PLUGIN_PATH:+:''${QT_PLUGIN_PATH}}"
            export LD_LIBRARY_PATH="${heliumGtk3}/lib:${fcitx5Gtk}/lib:${fcitx5Qt}/lib''${LD_LIBRARY_PATH:+:''${LD_LIBRARY_PATH}}"
            if [[ -r "''${OMNI_HELIUM_GTK3_IMMODULES_CACHE:-}" ]]; then
              export GTK_IM_MODULE_FILE="''${OMNI_HELIUM_GTK3_IMMODULES_CACHE}"
            fi
            export GTK_PATH="${fcitx5Gtk}/lib/gtk-3.0:${heliumGtk3}/lib/gtk-3.0''${GTK_PATH:+:''${GTK_PATH}}"

            # Ensure VA-API DRI drivers & TLS CA certificates are always discoverable
            export LIBVA_DRIVERS_PATH="''${LIBVA_DRIVERS_PATH:-''${DEFAULT_VAAPI_DRIVERS}}"
            if [[ -z "''${SSL_CERT_FILE:-}" ]]; then
              for ca_file in \
                /etc/ssl/certs/ca-certificates.crt \
                /etc/ssl/certs/ca-bundle.crt \
                "${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt"; do
                if [[ -f "$ca_file" ]]; then
                  export SSL_CERT_FILE="$ca_file"
                  export NIX_SSL_CERT_FILE="''${NIX_SSL_CERT_FILE:-$ca_file}"
                  break
                fi
              done
            fi

            # Parse caller arguments so Chromium last-wins flags merge cleanly
            PASS_ARGS=()
            USER_ENABLE_FEATURES=()
            USER_DISABLE_FEATURES=()
            USER_LOAD_EXTENSIONS=()
            HAS_DISK_CACHE_ARG=0
            HAS_RENDER_NODE_ARG=0
            HAS_RASTER_THREADS_ARG=0
            HAS_OZONE_HINT_ARG=0
            HAS_GTK_VERSION_ARG=0
            HAS_FORCE_A11Y_ARG=0

            while [[ $# -gt 0 ]]; do
              case "$1" in
                --)
                  PASS_ARGS+=("$@")
                  break
                  ;;
                --enable-features=*)
                  val="''${1#--enable-features=}"
                  [[ -n "$val" ]] && USER_ENABLE_FEATURES+=("$val")
                  shift
                  ;;
                --enable-features)
                  if [[ $# -ge 2 ]]; then
                    [[ -n "$2" ]] && USER_ENABLE_FEATURES+=("$2")
                    shift 2
                  else
                    shift
                  fi
                  ;;
                --disable-features=*)
                  val="''${1#--disable-features=}"
                  [[ -n "$val" ]] && USER_DISABLE_FEATURES+=("$val")
                  shift
                  ;;
                --disable-features)
                  if [[ $# -ge 2 ]]; then
                    [[ -n "$2" ]] && USER_DISABLE_FEATURES+=("$2")
                    shift 2
                  else
                    shift
                  fi
                  ;;
                --load-extension=*)
                  val="''${1#--load-extension=}"
                  [[ -n "$val" ]] && USER_LOAD_EXTENSIONS+=("$val")
                  shift
                  ;;
                --load-extension)
                  if [[ $# -ge 2 ]]; then
                    [[ -n "$2" ]] && USER_LOAD_EXTENSIONS+=("$2")
                    shift 2
                  else
                    shift
                  fi
                  ;;
                --disk-cache-dir=*|--disk-cache-dir)
                  HAS_DISK_CACHE_ARG=1
                  PASS_ARGS+=("$1")
                  shift
                  ;;
                --render-node-override=*|--render-node-override)
                  HAS_RENDER_NODE_ARG=1
                  PASS_ARGS+=("$1")
                  shift
                  ;;
                --num-raster-threads=*|--num-raster-threads)
                  HAS_RASTER_THREADS_ARG=1
                  PASS_ARGS+=("$1")
                  shift
                  ;;
                --ozone-platform-hint=*|--ozone-platform-hint|--ozone-platform=*|--ozone-platform)
                  HAS_OZONE_HINT_ARG=1
                  PASS_ARGS+=("$1")
                  shift
                  ;;
                --gtk-version=*|--gtk-version)
                  HAS_GTK_VERSION_ARG=1
                  PASS_ARGS+=("$1")
                  shift
                  ;;
                --force-renderer-accessibility=*|--force-renderer-accessibility|--disable-renderer-accessibility)
                  HAS_FORCE_A11Y_ARG=1
                  PASS_ARGS+=("$1")
                  shift
                  ;;
                *)
                  PASS_ARGS+=("$1")
                  shift
                  ;;
              esac
            done

            # Detect Intel GPU (vendor 0x8086 / i915 / xe), NVIDIA dual-GPU, and Intel Gen6-Gen8 PCI IDs
            HAS_INTEL=0
            HAS_NVIDIA=0
            INTEL_BOOT_VGA=0
            INTEL_DEV_ID=""
            INTEL_RENDER_NODE=""

            for card in /sys/class/drm/card[0-9]*; do
              [[ -r "$card/device/vendor" ]] || continue
              vendor="$(tr '[:upper:]' '[:lower:]' < "$card/device/vendor" 2>/dev/null || true)"
              drv="$(basename "$(readlink -f "$card/device/driver" 2>/dev/null || true)" 2>/dev/null || true)"
              boot_vga="$(cat "$card/device/boot_vga" 2>/dev/null || echo 0)"
              if [[ "$vendor" == "0x8086" || "$drv" == "i915" || "$drv" == "xe" ]]; then
                HAS_INTEL=1
                [[ "$boot_vga" == "1" ]] && INTEL_BOOT_VGA=1
                if [[ -z "$INTEL_DEV_ID" && -r "$card/device/device" ]]; then
                  INTEL_DEV_ID="$(tr '[:upper:]' '[:lower:]' < "$card/device/device" 2>/dev/null || true)"
                fi
              elif [[ "$vendor" == "0x10de" || "$drv" == "nvidia" || "$drv" == "nouveau" ]]; then
                HAS_NVIDIA=1
              fi
            done

            for rnode in /sys/class/drm/renderD*; do
              [[ -e "$rnode/device" ]] || continue
              vendor="$(tr '[:upper:]' '[:lower:]' < "$rnode/device/vendor" 2>/dev/null || true)"
              drv="$(basename "$(readlink -f "$rnode/device/driver" 2>/dev/null || true)" 2>/dev/null || true)"
              if [[ "$vendor" == "0x8086" || "$drv" == "i915" || "$drv" == "xe" ]]; then
                INTEL_RENDER_NODE="/dev/dri/$(basename "$rnode")"
                if [[ -z "$INTEL_DEV_ID" && -r "$rnode/device/device" ]]; then
                  INTEL_DEV_ID="$(tr '[:upper:]' '[:lower:]' < "$rnode/device/device" 2>/dev/null || true)"
                fi
                break
              fi
            done

            # Intel Gen6-Gen8 (Sandy/Ivy/Haswell/Broadwell) -> i965 + Haswell VA-API bridge; Gen9+ -> iHD
            IS_GEN6_TO_8=0
            case "$INTEL_DEV_ID" in
              0x01*|0x04*|0x0a*|0x0c*|0x0d*|0x16*)
                IS_GEN6_TO_8=1
                ;;
            esac

            EXTRA_FLAGS=()
            ENABLE_FEATURES=(
              "AcceleratedVideoDecoder"
              "AcceleratedVideoDecodeLinux"
              "AcceleratedVideoDecodeLinuxGL"
              "VaapiIgnoreDriverChecks"
              "CanvasOopRasterization"
              "BackForwardCache"
              "UseEcoQoSForBackgroundProcess"
            )
            if [[ -n "''${WAYLAND_DISPLAY:-}" ]]; then
              ENABLE_FEATURES+=("WaylandWindowDecorations")
            fi
            DISABLE_FEATURES=()
            LOAD_EXTENSIONS=()
            USE_BRIDGE_PRELOAD=0

            if [[ "$HAS_INTEL" -eq 1 ]]; then
              # Dual-GPU Mesa pin so NVIDIA GLVND (10_nvidia.json) never hijacks Intel EGL
              if [[ ( "$HAS_NVIDIA" -eq 1 || -f "$NVIDIA_EGL" ) && -f "$MESA_EGL" && -z "''${__EGL_VENDOR_LIBRARY_FILENAMES:-}" ]]; then
                export __EGL_VENDOR_LIBRARY_FILENAMES="$MESA_EGL"
              fi
              if [[ "$HAS_RENDER_NODE_ARG" -eq 0 ]]; then
                if [[ -n "$INTEL_RENDER_NODE" && -e "$INTEL_RENDER_NODE" ]]; then
                  EXTRA_FLAGS+=("--render-node-override=''${INTEL_RENDER_NODE}")
                elif [[ "$HAS_NVIDIA" -eq 1 && -e "/dev/dri/renderD128" ]]; then
                  EXTRA_FLAGS+=("--render-node-override=/dev/dri/renderD128")
                fi
              fi

              if [[ "$IS_GEN6_TO_8" -eq 1 ]]; then
                export LIBVA_DRIVER_NAME="''${LIBVA_DRIVER_NAME:-i965}"
                if [[ "''${OMNI_KEEP_SYSTEM_VAAPI_DRIVER:-0}" != "1" && -d "$HASWELL_VAAPI_DIR" ]]; then
                  case ":''${LIBVA_DRIVERS_PATH}:" in
                    ":''${HASWELL_VAAPI_DIR}:"*) ;;
                    *) export LIBVA_DRIVERS_PATH="''${HASWELL_VAAPI_DIR}:''${LIBVA_DRIVERS_PATH}" ;;
                  esac
                fi
                if [[ "''${OMNI_DISABLE_HASWELL_VAAPI_BRIDGE:-0}" != "1" && -f "$BRIDGE_SO" ]]; then
                  USE_BRIDGE_PRELOAD=1
                fi
                EXTRA_FLAGS+=(
                  "--use-gl=angle"
                  "--use-angle=gl"
                  "--ignore-gpu-blocklist"
                  "--enable-gpu-rasterization"
                )
                DISABLE_FEATURES+=("AcceleratedVideoDecodeLinuxZeroCopyGL" "Vulkan")
                if [[ "''${OMNI_HELIUM_DISABLE_HW_EXT:-0}" != "1" && -d "$OMNI_EXT_DIR" ]]; then
                  LOAD_EXTENSIONS+=("$OMNI_EXT_DIR")
                fi
              else
                export LIBVA_DRIVER_NAME="''${LIBVA_DRIVER_NAME:-iHD}"
                EXTRA_FLAGS+=(
                  "--ignore-gpu-blocklist"
                  "--enable-gpu-rasterization"
                  "--enable-zero-copy"
                )
                ENABLE_FEATURES+=("AcceleratedVideoDecodeLinuxZeroCopyGL")
              fi
            fi

            # Allow direct local WebRTC ICE candidates for LAN security cameras (e.g., 192.168.1.20:1984)
            DISABLE_FEATURES+=("WebRtcHideLocalIpsWithMdns")

            # Always load Vietnamese IME cursor context tracking & recomposition guard extension on Linux/NixOS
            if [[ "''${OMNI_HELIUM_DISABLE_VI_IME_EXT:-0}" != "1" && -d "$OMNI_VI_IME_EXT_DIR" ]]; then
              LOAD_EXTENSIONS+=("$OMNI_VI_IME_EXT_DIR")
            fi

            # Enable smoother Chromium impulse scrolling (chrome:// & PDF) + macOS inertial smooth scroll extension on X11
            ENABLE_FEATURES+=("WindowsScrollingPersonality")
            EXTRA_FLAGS+=("--enable-smooth-scrolling")
            if [[ "''${OMNI_HELIUM_DISABLE_SMOOTH_SCROLL_EXT:-0}" != "1" && -d "$OMNI_SMOOTH_SCROLL_EXT_DIR" ]]; then
              LOAD_EXTENSIONS+=("$OMNI_SMOOTH_SCROLL_EXT_DIR")
            fi

            # Always load Omni-style Tab Unread & Notification Badges extension
            if [[ "''${OMNI_HELIUM_DISABLE_TAB_BADGES_EXT:-0}" != "1" && -d "$OMNI_TAB_BADGES_EXT_DIR" ]]; then
              LOAD_EXTENSIONS+=("$OMNI_TAB_BADGES_EXT_DIR")
            fi

            # Merge user-supplied --enable-features, --disable-features, and --load-extension
            if [[ ''${#USER_ENABLE_FEATURES[@]} -gt 0 ]]; then
              ENABLE_FEATURES+=("''${USER_ENABLE_FEATURES[@]}")
            fi
            if [[ ''${#USER_DISABLE_FEATURES[@]} -gt 0 ]]; then
              DISABLE_FEATURES+=("''${USER_DISABLE_FEATURES[@]}")
            fi
            if [[ ''${#USER_LOAD_EXTENSIONS[@]} -gt 0 ]]; then
              LOAD_EXTENSIONS+=("''${USER_LOAD_EXTENSIONS[@]}")
            fi

            join_by_comma() {
              local IFS=","
              echo "$*"
            }

            EXTRA_FLAGS+=("--enable-features=$(join_by_comma "''${ENABLE_FEATURES[@]}")")
            if [[ ''${#DISABLE_FEATURES[@]} -gt 0 ]]; then
              EXTRA_FLAGS+=("--disable-features=$(join_by_comma "''${DISABLE_FEATURES[@]}")")
            fi
            if [[ ''${#LOAD_EXTENSIONS[@]} -gt 0 ]]; then
              EXTRA_FLAGS+=("--load-extension=$(join_by_comma "''${LOAD_EXTENSIONS[@]}")")
            fi

            # Dynamic raster thread cap: 2 on <= 4 cores or Haswell Tier 1, 4 on > 4 modern cores
            if [[ "$HAS_RASTER_THREADS_ARG" -eq 0 ]]; then
              CPU_CORES="$(nproc 2>/dev/null || echo 4)"
              if [[ "$IS_GEN6_TO_8" -eq 1 || "$CPU_CORES" -le 4 ]]; then
                EXTRA_FLAGS+=("--num-raster-threads=2")
              else
                EXTRA_FLAGS+=("--num-raster-threads=4")
              fi
            fi

            # Offload disposable HTTP cache to tmpfs ($XDG_RUNTIME_DIR/helium-cache), preserving ~/.config/net.imput.helium
            if [[ "''${OMNI_DISABLE_TMPFS_CACHE:-0}" != "1" && "$HAS_DISK_CACHE_ARG" -eq 0 ]]; then
              if [[ -n "''${XDG_RUNTIME_DIR:-}" && -d "''${XDG_RUNTIME_DIR}" ]]; then
                HELIUM_CACHE_DIR="''${XDG_RUNTIME_DIR}/helium-cache"
              else
                HELIUM_CACHE_DIR="/tmp/helium-cache-$(id -u)"
              fi
              mkdir -p "$HELIUM_CACHE_DIR" 2>/dev/null || true
              chmod 700 "$HELIUM_CACHE_DIR" 2>/dev/null || true
              EXTRA_FLAGS+=(
                "--disk-cache-dir=''${HELIUM_CACHE_DIR}"
                "--disk-cache-size=268435456"
              )
            fi

            # fcitx5 IME & Wayland/X11 Ozone integration
            export GTK_IM_MODULE="''${GTK_IM_MODULE:-fcitx}"
            export QT_IM_MODULE="''${QT_IM_MODULE:-fcitx}"
            export XMODIFIERS="''${XMODIFIERS:-@im=fcitx}"
            export INPUT_METHOD="''${INPUT_METHOD:-fcitx}"
            export SDL_IM_MODULE="''${SDL_IM_MODULE:-fcitx}"
            if [[ "$HAS_OZONE_HINT_ARG" -eq 0 ]]; then
              EXTRA_FLAGS+=("--ozone-platform-hint=auto")
            fi
            if [[ "$HAS_GTK_VERSION_ARG" -eq 0 ]]; then
              EXTRA_FLAGS+=("--gtk-version=3")
            fi
            if [[ -n "''${WAYLAND_DISPLAY:-}" ]]; then
              EXTRA_FLAGS+=("--enable-wayland-ime" "--wayland-text-input-version=3")
            fi

            # Preload Haswell i965 VA-API bridge strictly for the Helium process itself
            if [[ "$USE_BRIDGE_PRELOAD" -eq 1 ]]; then
              export LD_PRELOAD="''${BRIDGE_SO}''${LD_PRELOAD:+:''${LD_PRELOAD}}"
            fi

            # Preload X11 Omnibox Tab->Enter suggestion navigation shim for Helium main browser process
            if [[ "''${OMNI_HELIUM_DISABLE_OMNIBOX_TAB_SHIM:-0}" != "1" && -f "$OMNIBOX_TAB_SHIM_SO" && -z "''${WAYLAND_DISPLAY:-}" ]]; then
              if [[ "''${ACCESSIBILITY_ENABLED:-0}" != "1" ]]; then
                export OMNI_HELIUM_INTERNAL_ATK_ONLY=1
                export ACCESSIBILITY_ENABLED=1
              fi
              if [[ "$HAS_FORCE_A11Y_ARG" -eq 0 ]]; then
                EXTRA_FLAGS+=("--force-renderer-accessibility=form-controls")
              fi
              export LD_PRELOAD="''${OMNIBOX_TAB_SHIM_SO}''${LD_PRELOAD:+:''${LD_PRELOAD}}"
            fi

            # Ensure local loopback HEVC-to-H.264 VA-API bridge is running for LAN H.265 cameras
            if [[ "''${OMNI_DISABLE_HEVC_BRIDGE:-0}" != "1" && -x "$OMNI_HEVC_BRIDGE_BIN" ]]; then
              HEVC_BRIDGE_PORT="''${OMNI_HEVC_BRIDGE_PORT:-19845}"
              if ! (echo >/dev/tcp/127.0.0.1/"$HEVC_BRIDGE_PORT") >/dev/null 2>&1; then
                if command -v systemctl >/dev/null 2>&1 && systemctl --user start omni-hevc-bridge.service >/dev/null 2>&1; then
                  :
                else
                  nohup "$OMNI_HEVC_BRIDGE_BIN" </dev/null >/dev/null 2>&1 &
                fi
              fi
            fi

            exec "$HELIUM_BIN" "''${EXTRA_FLAGS[@]}" ''${PASS_ARGS[@]+"''${PASS_ARGS[@]}"}
          '';
        in
        pkgs.stdenv.mkDerivation {
          pname = "omni-helium";
          version = heliumPkg.version or "0.22.5.1";
          dontUnpack = true;
          nativeBuildInputs = [ pkgs.makeWrapper pkgs.gawk pkgs.gnused pkgs.bash ];

          installPhase = ''
            runHook preInstall
            test -x "${heliumPkg}/opt/helium/helium"
            mkdir -p "$out/bin" "$out/lib" "$out/share/applications" "$out/share/omni-helium"

            cp "${bridgePkg}/lib/libomni_i965_vaapi_bridge.so" "$out/lib/libomni_i965_vaapi_bridge.so"
            cp "${omniboxTabShim}/lib/libomni_helium_omnibox_tab.so" "$out/lib/libomni_helium_omnibox_tab.so"
            ln -s "${omniHeliumExt}/share/omni-helium/omni-hw-media-ext" "$out/share/omni-helium/omni-hw-media-ext"
            ln -s "${omniViImeExt}/share/omni-helium/omni-vi-ime-ext" "$out/share/omni-helium/omni-vi-ime-ext"
            ln -s "${omniSmoothScrollExt}/share/omni-helium/omni-smooth-scroll-ext" "$out/share/omni-helium/omni-smooth-scroll-ext"
            ln -s "${omniTabBadgesExt}/share/omni-helium/omni-tab-badges-ext" "$out/share/omni-helium/omni-tab-badges-ext"
            ln -s "${omniHevcBridge}/bin/omni-hevc-bridge" "$out/bin/omni-hevc-bridge"

            # Generate ABI-matched GTK3 immodules.cache including fcitx5-gtk
            # Note: gtk-query-immodules-3.0 lives in gtk3.dev in Nixpkgs (fail-fast if im-fcitx5.so missing!)
            GTK3_QUERY_BIN="${heliumGtk3.dev}/bin/gtk-query-immodules-3.0"
            if [[ ! -x "$GTK3_QUERY_BIN" ]]; then
              GTK3_QUERY_BIN="${heliumGtk3}/bin/gtk-query-immodules-3.0"
            fi
            test -x "$GTK3_QUERY_BIN"
            "$GTK3_QUERY_BIN" \
              "${heliumGtk3}"/lib/gtk-3.0/*/immodules/*.so \
              "${fcitx5Gtk}"/lib/gtk-3.0/*/immodules/*.so \
              > "$out/share/omni-helium/gtk3-immodules.cache"
            test -s "$out/share/omni-helium/gtk3-immodules.cache"
            grep -q 'im-fcitx5\.so' "$out/share/omni-helium/gtk3-immodules.cache"

            # Extract upstream LD_LIBRARY_PATH / QT_PLUGIN_PATH setup before its final exec
            if [[ -r "${heliumPkg}/bin/helium" ]]; then
              awk '
                NR == 1 && /^#!/ { next }
                /^[[:space:]]*exec([[:space:]]|$)/ { exit }
                { print }
              ' "${heliumPkg}/bin/helium" > "$out/share/omni-helium/upstream-env.sh"
              bash -n "$out/share/omni-helium/upstream-env.sh"
            else
              : > "$out/share/omni-helium/upstream-env.sh"
            fi

            install -m755 "${heliumWrapperScript}" "$out/bin/.helium-inner"
            makeWrapper "$out/bin/.helium-inner" "$out/bin/helium" \
              --suffix PATH : "${pkgs.lib.makeBinPath [ pkgs.coreutils ]}" \
              --set OMNI_HELIUM_UPSTREAM_ENV "$out/share/omni-helium/upstream-env.sh" \
              --set OMNI_HELIUM_GTK3_IMMODULES_CACHE "$out/share/omni-helium/gtk3-immodules.cache"

            ln -s helium "$out/bin/omni-helium"

            # Install single helium.desktop matching mimeapps.list + Cinnamon grouped-window-list StartupWMClass
            if [[ -f "${heliumPkg}/share/applications/helium.desktop" ]]; then
              sed -E \
                -e "s#^Exec=([^[:space:]]*/)?helium([[:space:]]|\$)#Exec=$out/bin/helium\\2#g" \
                "${heliumPkg}/share/applications/helium.desktop" > "$out/share/applications/helium.desktop"
              if ! grep -q '^StartupWMClass=' "$out/share/applications/helium.desktop"; then
                printf '\nStartupWMClass=Helium\n' >> "$out/share/applications/helium.desktop"
              fi
            else
              cat > "$out/share/applications/helium.desktop" <<EOF
            [Desktop Entry]
            Version=1.0
            Name=Helium
            GenericName=Web Browser
            Comment=Helium Web Browser with Omni Hardware Video & Realtime Camera Optimization
            Exec=$out/bin/helium %U
            Terminal=false
            Type=Application
            Icon=helium
            Categories=Network;WebBrowser;
            MimeType=text/html;text/xml;application/xhtml+xml;x-scheme-handler/http;x-scheme-handler/https;
            StartupNotify=true
            StartupWMClass=Helium
            EOF
            fi

            if [[ -d "${heliumPkg}/share/icons" ]]; then
              ln -s "${heliumPkg}/share/icons" "$out/share/icons"
            fi
            if [[ -d "${heliumPkg}/share/pixmaps" ]]; then
              ln -s "${heliumPkg}/share/pixmaps" "$out/share/pixmaps"
            fi
            runHook postInstall
          '';

          meta = with pkgs.lib; {
            description = "Omni-optimized Helium Browser for NixOS (Intel Haswell i965 VA-API 1080p60 H.264, Dual-GPU Mesa pin, tmpfs cache, realtime LAN camera guard)";
            mainProgram = "helium";
            platforms = [ "x86_64-linux" ];
          };
        };
    in
    {
      packages.x86_64-linux =
        let
          pkgs = nixpkgs.legacyPackages.x86_64-linux;
          heliumPkgs =
            if (helium-browser-nix-flake ? inputs) && (helium-browser-nix-flake.inputs ? nixpkgs) then
              helium-browser-nix-flake.inputs.nixpkgs.legacyPackages.x86_64-linux
            else
              pkgs;
          bridge = mkHaswellVaapiBridge pkgs;
          wrapper = mkOmniBrowserWrapper pkgs bridge;
          omniHeliumExt = mkOmniHeliumHwMediaExt pkgs;
          omniViImeExt = mkOmniViImeExt pkgs;
          omniSmoothScrollExt = mkOmniSmoothScrollExt pkgs;
          omniTabBadgesExt = mkOmniTabBadgesExt pkgs;
          omniboxTabShim = mkOmniHeliumOmniboxTabShim heliumPkgs;
          omniHevcBridge = mkOmniHevcBridge pkgs;
          heliumPkg = helium-browser-nix-flake.packages.x86_64-linux.default;
          omniHelium = mkOmniHelium pkgs heliumPkgs heliumPkg bridge omniHeliumExt omniViImeExt omniSmoothScrollExt omniTabBadgesExt omniboxTabShim omniHevcBridge;
        in
        {
          omni-vaapi-haswell-bridge = bridge;
          omni-browser-wrapper = wrapper;
          omni-helium-hw-media-ext = omniHeliumExt;
          omni-vi-ime-ext = omniViImeExt;
          omni-smooth-scroll-ext = omniSmoothScrollExt;
          omni-tab-badges-ext = omniTabBadgesExt;
          omni-helium-omnibox-tab-shim = omniboxTabShim;
          omni-hevc-bridge = omniHevcBridge;
          omni-helium = omniHelium;
          default = wrapper;
        };

      nixosModules.omni-browser = { config, lib, pkgs, ... }:
        let
          cfg = config.programs.omni-browser;
          system = pkgs.stdenv.hostPlatform.system;
          defaultPkg =
            if system == "x86_64-linux" then
              self.packages.x86_64-linux.omni-browser-wrapper
            else
              pkgs.emptyDirectory;
        in
        {
          options.programs.omni-browser = {
            enable = lib.mkEnableOption "Omni Browser with Adaptive Hardware Video & Audio Engine";

            codecPolicy = lib.mkOption {
              type = lib.types.enum [ "auto" "max_resolution" "battery_music_saver" ];
              default = "auto";
              description = ''
                Adaptive video codec policy:
                - auto: hardware-matched tier (H.264 on Gen6-Gen8 Haswell, VP9/HEVC on Tier 2, AV1 on Tier 3)
                - max_resolution: allow software VP9/AV1 4K playback
                - battery_music_saver: force HW H.264 + Ambient Mode off
              '';
            };

            enableHaswellVaapiBridge = lib.mkOption {
              type = lib.types.bool;
              default = true;
              description = "Enable user-space Intel Haswell/Gen6-Gen8 i965 VA-API bridge (VA_FOURCC_BGRA<->ARGB + eager BO allocation).";
            };

            package = lib.mkOption {
              type = lib.types.package;
              default = defaultPkg;
              description = "Omni Browser wrapper package to install.";
            };
          };

          config = lib.mkIf cfg.enable {
            environment.systemPackages =
              [ cfg.package ]
              ++ lib.optional (cfg.enableHaswellVaapiBridge && system == "x86_64-linux")
                self.packages.x86_64-linux.omni-vaapi-haswell-bridge;

            environment.sessionVariables = {
              OMNI_MEDIA_CODEC_POLICY = cfg.codecPolicy;
              OMNI_DISABLE_HASWELL_VAAPI_BRIDGE =
                if cfg.enableHaswellVaapiBridge then "0" else "1";
              LIBVA_DRIVERS_PATH = "/run/opengl-driver/lib/dri:/run/opengl-driver-32/lib/dri";
            };

            hardware.graphics.extraPackages = lib.optionals (system == "x86_64-linux") (
              [ pkgs.intel-media-driver ]
              ++ lib.optional cfg.enableHaswellVaapiBridge pkgs.intel-vaapi-driver
            );
          };
        };

      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShell {
          name = "omni-browser-devshell";
          packages =
            [
              pkgs.git
              pkgs.python3
              pkgs.nodejs_22
              pkgs.rustc
              pkgs.cargo
              pkgs.pkg-config
              pkgs.ninja
            ]
            ++ pkgs.lib.optionals pkgs.stdenv.isLinux [
              pkgs.gcc
              pkgs.libva
              pkgs.libdrm
              pkgs.libva-utils
            ];
          shellHook = ''
            echo "Omni Browser devShell (${pkgs.stdenv.hostPlatform.system}) ready."
          '';
        };
      });
    };
}
