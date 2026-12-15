<?php
// A signed dashboard release can be installed without running unrelated WordPress cron jobs.
if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

final class PN_Connector_Updates {
	const KEY = '__PN_UPDATE_KEY__';
	const FILE = 'publishing-network/publishing-network.php';

	public static function routes() {
		register_rest_route(
			'publishing-network/v1',
			'/connector-update',
			array(
				'methods'             => 'POST',
				'permission_callback' => array( self::class, 'authorize' ),
				'callback'            => array( self::class, 'apply' ),
			)
		);
	}

	// The application password alone never authorizes a plugin update.
	public static function authorize( $request ) {
		if ( ! current_user_can( 'edit_posts' ) ) {
			return false;
		}
		$data = $request->get_json_params();
		if ( ! is_array( $data ) || ! is_int( $data['expires'] ?? null )
			|| $data['expires'] <= time() || $data['expires'] > time() + 300
			|| ! is_string( $data['site'] ?? null )
			|| ! in_array( $data['site'], array( untrailingslashit( home_url() ), untrailingslashit( site_url() ) ), true )
			|| ! is_string( $data['version'] ?? null ) || ! preg_match( '/^\d+\.\d+\.\d+$/D', $data['version'] )
			|| ! is_string( $data['digest'] ?? null ) || ! preg_match( '/^[a-f0-9]{64}$/D', $data['digest'] )
			|| ! is_string( $data['signature'] ?? null ) ) {
			return false;
		}
		$message = implode( "\n", array( 'pn-connector-v1', $data['site'], $data['version'], $data['digest'], $data['expires'] ) );
		$key     = base64_decode( self::KEY, true );
		$sig     = base64_decode( $data['signature'], true );
		if ( ! $key || 32 !== strlen( $key ) || ! $sig || 64 !== strlen( $sig ) ) {
			return false;
		}
		if ( function_exists( 'sodium_crypto_sign_verify_detached' ) ) {
			return sodium_crypto_sign_verify_detached( $sig, $message, $key );
		}
		return class_exists( 'ParagonIE_Sodium_Compat' ) && ParagonIE_Sodium_Compat::crypto_sign_verify_detached( $sig, $message, $key );
	}

	public static function apply( $request ) {
		$data = $request->get_json_params();
		if ( version_compare( $data['version'], PN_CONNECTOR_VERSION, '<=' ) ) {
			return array( 'changed' => false );
		}
		require_once ABSPATH . 'wp-admin/includes/file.php';
		require_once ABSPATH . 'wp-admin/includes/plugin.php';
		require_once ABSPATH . 'wp-admin/includes/class-wp-upgrader.php';
		$file = WP_PLUGIN_DIR . '/' . self::FILE;
		if ( realpath( $file ) !== realpath( __DIR__ . '/publishing-network.php' )
			|| ! is_plugin_active( self::FILE ) || is_multisite() || ( new WP_Automatic_Updater() )->is_disabled()
			|| 'direct' !== get_filesystem_method( array(), WP_PLUGIN_DIR ) ) {
			return new WP_Error( 'pn_update_blocked', 'Check the plugin installation and WordPress file update settings.', array( 'status' => 403 ) );
		}
		if ( ! WP_Upgrader::create_lock( 'auto_updater' ) ) {
			return new WP_Error( 'pn_update_busy', 'Another WordPress update is running.', array( 'status' => 409 ) );
		}
		try {
			$installed = get_plugin_data( $file, false, false );
			if ( version_compare( $installed['Version'], $data['version'], '>=' ) ) {
				return array( 'changed' => false );
			}
			return self::install( $data['version'], $data['digest'] );
		} finally {
			WP_Upgrader::release_lock( 'auto_updater' );
		}
	}

	private static function install( $version, $digest ) {
		// Neither the package URL nor the plugin path comes from the REST request.
		$url = dirname( PN_UPDATE_INFO_URL ) . '/download?v=' . $version;
		if ( 'https' !== wp_parse_url( $url, PHP_URL_SCHEME ) ) {
			return new WP_Error( 'pn_update_origin', 'The update feed requires HTTPS.', array( 'status' => 400 ) );
		}
		$zip = download_url( $url, 25 );
		if ( is_wp_error( $zip ) ) {
			return new WP_Error( 'pn_update_download', 'Could not download the connector.', array( 'status' => 502 ) );
		}
		// Supply the checked local ZIP to core only for this call. Bulk mode keeps the active plugin active.
		$offer = static function () use ( $zip, $version ) {
			$update = (object) array( 'plugin' => self::FILE, 'slug' => 'publishing-network', 'new_version' => $version, 'package' => $zip );
			return (object) array( 'response' => array( self::FILE => $update ) );
		};
		try {
			if ( ! hash_equals( $digest, hash_file( 'sha256', $zip ) ) ) {
				return new WP_Error( 'pn_update_digest', 'The connector package does not match this release.', array( 'status' => 409 ) );
			}
			add_filter( 'pre_site_transient_update_plugins', $offer, PHP_INT_MAX );
			$upgrader = new Plugin_Upgrader( new Automatic_Upgrader_Skin() );
			$results = $upgrader->bulk_upgrade( array( self::FILE ) );
			if ( empty( $results[ self::FILE ] ) || is_wp_error( $results[ self::FILE ] ) ) {
				return new WP_Error( 'pn_update_failed', 'WordPress could not install the connector.', array( 'status' => 500 ) );
			}
			return array( 'changed' => true );
		} finally {
			remove_filter( 'pre_site_transient_update_plugins', $offer, PHP_INT_MAX );
			if ( file_exists( $zip ) ) {
				wp_delete_file( $zip );
			}
		}
	}
}

add_action( 'rest_api_init', array( PN_Connector_Updates::class, 'routes' ) );
