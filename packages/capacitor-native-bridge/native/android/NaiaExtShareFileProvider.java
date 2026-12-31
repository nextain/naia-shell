package land.naia.capacitor.ext;

import androidx.core.content.FileProvider;

/**
 * Dedicated FileProvider subclass for NaiaExtBridge shareFile URIs.
 * Prevents Android manifest merger and authority/resource conflicts with
 * Capacitor's default FileProvider or third-party FileProvider declarations.
 */
public class NaiaExtShareFileProvider extends FileProvider {
}
