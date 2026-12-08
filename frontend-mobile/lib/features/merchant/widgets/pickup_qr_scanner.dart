import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:permission_handler/permission_handler.dart';

import '../../../core/theme/app_theme.dart';

class PickupQrScanner extends StatefulWidget {
  const PickupQrScanner({
    super.key,
    required this.enabled,
    required this.onCode,
  });

  final bool enabled;
  final ValueChanged<String> onCode;

  @override
  State<PickupQrScanner> createState() => _PickupQrScannerState();
}

class _PickupQrScannerState extends State<PickupQrScanner>
    with WidgetsBindingObserver {
  MobileScannerController? _controller;
  PermissionStatus? _permission;
  Future<void> _cameraOperation = Future<void>.value();
  bool _requesting = false;
  bool _foreground = true;
  bool _captured = false;
  bool _cameraError = false;
  CameraFacing _facing = CameraFacing.back;

  bool get _shouldRun =>
      widget.enabled &&
      _foreground &&
      !_captured &&
      _permission == PermissionStatus.granted;

  @override
  void initState() {
    super.initState();
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    _foreground = lifecycle == null || lifecycle == AppLifecycleState.resumed;
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didUpdateWidget(PickupQrScanner oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.enabled != oldWidget.enabled) {
      if (widget.enabled) _captured = false;
      _syncCamera();
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    if (_foreground && _permission != null && !_requesting) {
      unawaited(_readPermission());
    } else if (!_foreground) {
      _syncCamera();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    final controller = _controller;
    if (controller != null) {
      unawaited(_cameraOperation.whenComplete(controller.dispose));
    }
    super.dispose();
  }

  Future<void> _readPermission() async {
    try {
      final status = await Permission.camera.status;
      if (!mounted || !_foreground || _requesting) return;
      // Android's status API can report denied for a permanent denial.
      if (_permission == PermissionStatus.permanentlyDenied &&
          status == PermissionStatus.denied) {
        return;
      }
      _setPermission(status);
    } on Exception {
      if (mounted) setState(() => _cameraError = true);
    }
  }

  Future<void> _requestCamera() async {
    if (_requesting || !widget.enabled) return;
    setState(() {
      _requesting = true;
      _cameraError = false;
    });
    try {
      final status = await Permission.camera.request();
      if (mounted) _setPermission(status);
    } on Exception {
      if (mounted) setState(() => _cameraError = true);
    } finally {
      if (mounted) setState(() => _requesting = false);
    }
  }

  void _setPermission(PermissionStatus status) {
    setState(() {
      _permission = status;
      if (status == PermissionStatus.granted) {
        _controller ??= MobileScannerController(
          autoStart: false,
          facing: CameraFacing.back,
          formats: const [BarcodeFormat.qrCode],
          detectionSpeed: DetectionSpeed.noDuplicates,
          returnImage: false,
        );
      }
    });
    // The native preview must be attached before the controller starts.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _syncCamera();
    });
  }

  void _syncCamera() {
    _queueCameraAction((controller) async {
      if (_shouldRun && !controller.value.isRunning) {
        await controller.start(cameraDirection: _facing);
      } else if (!_shouldRun && controller.value.isRunning) {
        await controller.stop();
      }
    });
  }

  void _queueCameraAction(
    Future<void> Function(MobileScannerController) action,
  ) {
    final controller = _controller;
    if (controller == null) return;
    _cameraOperation = _cameraOperation.then((_) async {
      if (!mounted) return;
      try {
        await action(controller);
      } on Exception {
        if (mounted) setState(() => _cameraError = true);
      }
    });
  }

  void _detect(BarcodeCapture capture) {
    if (!mounted || !_shouldRun) return;
    for (final barcode in capture.barcodes) {
      final raw = barcode.rawValue;
      if (barcode.format != BarcodeFormat.qrCode || raw == null) continue;
      _captured = true;
      _syncCamera();
      widget.onCode(raw);
      return;
    }
  }

  Future<void> _openSettings() async {
    try {
      if (await openAppSettings()) return;
    } on Exception {
      // Offer manual entry if the platform cannot open its settings.
    }
    if (mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Ouvre les réglages de CampusSave pour autoriser la caméra.',
          ),
        ),
      );
    }
  }

  void _retryCamera() {
    setState(() => _cameraError = false);
    _syncCamera();
  }

  @override
  Widget build(BuildContext context) {
    final controller = _controller;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_permission == PermissionStatus.granted && controller != null)
          ValueListenableBuilder<MobileScannerState>(
            valueListenable: controller,
            builder: (context, state, _) {
              final running = widget.enabled && state.isRunning;
              return Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  SizedBox(
                    height: 188,
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(16),
                      child: LayoutBuilder(
                        builder: (context, constraints) {
                          final size = Size(
                            constraints.maxWidth,
                            constraints.maxHeight,
                          );
                          return Stack(
                            fit: StackFit.expand,
                            children: [
                              MobileScanner(
                                controller: controller,
                                useAppLifecycleState: false,
                                scanWindow: _scanRect(size),
                                onDetect: _detect,
                                errorBuilder: (context, error) =>
                                    const SizedBox.shrink(),
                              ),
                              if (running) const _ScanOverlay(),
                              if (!running)
                                _cameraSurface(
                                  context,
                                  state,
                                  paused: !widget.enabled,
                                ),
                            ],
                          );
                        },
                      ),
                    ),
                  ),
                  if (widget.enabled && (state.error != null || _cameraError))
                    TextButton(
                      onPressed: _retryCamera,
                      child: const Text('Réessayer la caméra'),
                    ),
                  if (running) ...[
                    const Padding(
                      padding: EdgeInsets.only(top: 8),
                      child: Text(
                        'Placez le QR Code dans le cadre',
                        textAlign: TextAlign.center,
                      ),
                    ),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        IconButton(
                          tooltip: state.torchState == TorchState.on
                              ? 'Éteindre le flash'
                              : 'Allumer le flash',
                          onPressed: state.torchState == TorchState.unavailable
                              ? null
                              : () => _queueCameraAction((camera) async {
                                  if (_shouldRun) await camera.toggleTorch();
                                }),
                          icon: Icon(
                            state.torchState == TorchState.on
                                ? Icons.flash_on_rounded
                                : Icons.flash_off_rounded,
                          ),
                        ),
                        IconButton(
                          tooltip: 'Changer de caméra',
                          onPressed: state.availableCameras == 1
                              ? null
                              : () => _queueCameraAction((camera) async {
                                  if (!_shouldRun) return;
                                  await camera.switchCamera();
                                  if (camera.value.isRunning) {
                                    _facing = camera.value.cameraDirection;
                                  }
                                }),
                          icon: const Icon(Icons.flip_camera_android_outlined),
                        ),
                      ],
                    ),
                  ],
                ],
              );
            },
          )
        else
          _permissionPanel(context),
      ],
    );
  }

  Widget _permissionPanel(BuildContext context) {
    final blocked =
        _permission == PermissionStatus.permanentlyDenied ||
        _permission == PermissionStatus.restricted;
    final message = switch (_permission) {
      PermissionStatus.permanentlyDenied => 'La caméra est bloquée. Autorise-la dans les réglages de l’application.',
      PermissionStatus.restricted =>
        'Le système restreint l’accès à la caméra.',
      PermissionStatus.denied => 'L’accès à la caméra a été refusé. Tu peux réessayer ou saisir le code.',
      _ when _cameraError => 'La caméra est indisponible sur cet appareil.',
      _ => 'Placez le QR Code dans le cadre',
    };
    return Card(
      color: Theme.of(context).colorScheme.surfaceContainer,
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          children: [
            const Icon(
              Icons.qr_code_scanner_rounded,
              color: AppTheme.gold,
              size: 34,
            ),
            Text(message, textAlign: TextAlign.center),
            if (_requesting)
              const LinearProgressIndicator()
            else if (_permission != PermissionStatus.restricted)
              TextButton(
                onPressed: !widget.enabled
                    ? null
                    : blocked
                    ? _openSettings
                    : _requestCamera,
                child: Text(
                  blocked ? 'Ouvrir les réglages' : 'Activer la caméra',
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _cameraSurface(
    BuildContext context,
    MobileScannerState state, {
    required bool paused,
  }) => ColoredBox(
    color: Theme.of(context).colorScheme.surfaceContainerHighest,
    child: Center(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Text(
          paused
              ? 'Caméra en pause'
              : state.error != null || _cameraError
              ? 'Caméra indisponible. Tu peux saisir le code.'
              : 'Ouverture de la caméra…',
          textAlign: TextAlign.center,
        ),
      ),
    ),
  );
}

Rect _scanRect(Size size) => Rect.fromLTWH(
  size.width * .14,
  size.height * .12,
  size.width * .72,
  size.height * .76,
);

class _ScanOverlay extends StatefulWidget {
  const _ScanOverlay();

  @override
  State<_ScanOverlay> createState() => _ScanOverlayState();
}

class _ScanOverlayState extends State<_ScanOverlay>
    with SingleTickerProviderStateMixin {
  late final _line = AnimationController(
    vsync: this,
    duration: const Duration(seconds: 2),
  );

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (MediaQuery.disableAnimationsOf(context)) {
      _line.stop();
      _line.value = .5;
    } else if (!_line.isAnimating) {
      _line.repeat(reverse: true);
    }
  }

  @override
  void dispose() {
    _line.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) =>
      IgnorePointer(child: CustomPaint(painter: _ScanFramePainter(_line)));
}

class _ScanFramePainter extends CustomPainter {
  _ScanFramePainter(this.line) : super(repaint: line);

  final Animation<double> line;

  @override
  void paint(Canvas canvas, Size size) {
    final rect = _scanRect(size);
    final shade = Path()..fillType = PathFillType.evenOdd;
    shade.addRect(Offset.zero & size);
    shade.addRect(rect);
    canvas.drawPath(shade, Paint()..color = const Color(0x66000000));
    final gold = Paint()
      ..color = AppTheme.gold
      ..strokeWidth = 3
      ..strokeCap = StrokeCap.round;
    for (final (point, dx, dy) in [
      (rect.topLeft, 1.0, 1.0),
      (rect.topRight, -1.0, 1.0),
      (rect.bottomLeft, 1.0, -1.0),
      (rect.bottomRight, -1.0, -1.0),
    ]) {
      canvas.drawLine(point, point + Offset(dx * 18, 0), gold);
      canvas.drawLine(point, point + Offset(0, dy * 18), gold);
    }
    final y = rect.top + 8 + (rect.height - 16) * line.value;
    canvas.drawLine(
      Offset(rect.left + 7, y),
      Offset(rect.right - 7, y),
      gold..strokeWidth = 1.5,
    );
  }

  @override
  bool shouldRepaint(_ScanFramePainter oldDelegate) => oldDelegate.line != line;
}
